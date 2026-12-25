// Payment Service - Domain-specific service for payment operations
// Handles all payment-related business logic and database operations

import { databaseService } from '../core/DatabaseService.js';
import { type Payment, type ServiceOptions, type PaymentStatus, type PaymentMethod } from '../types/index.js';
import { isCalendarDay, utcNow } from '../utils/utcTime.util.js';
import { assertPayable, settleInvoice } from './invoiceSettlement.util.js';
import { toCents } from '../utils/taxYear.util.js';
import { companyToday } from '../utils/companyDay.util.js';
import { MONEY_TOLERANCE } from '../utils/invoiceRules.util.js';
import { assertOpen, paymentFigures, unrecordedFigures } from './closedBooks.util.js';
import { stripeService } from './StripeService.js';

const PAYMENT_STATUSES: readonly PaymentStatus[] = ['received', 'pending', 'failed', 'refunded'];
const PAYMENT_METHODS: readonly PaymentMethod[] = [
  'cash', 'check', 'bank_transfer', 'credit_card', 'paypal', 'stripe', 'other'
];

const REFUND_DATE_REQUIRED = 'A refunded payment needs a refund date';

/** Money that arrived, whether or not it was later returned. */
const isMoney = (status: string): boolean => status === 'received' || status === 'refunded';

/** An import or an API call must not store a value no screen or report reads. */
const assertKnown = (status: PaymentStatus | undefined, method: PaymentMethod | undefined): void => {
  if (status && !PAYMENT_STATUSES.includes(status)) {
    throw new Error(`Invalid status. Must be one of: ${PAYMENT_STATUSES.join(', ')}`);
  }
  if (method && !PAYMENT_METHODS.includes(method)) {
    throw new Error(`Invalid payment method. Must be one of: ${PAYMENT_METHODS.join(', ')}`);
  }
};

/**
 * Payment Service
 * Manages payment-related operations with proper validation and security
 */
export class PaymentService {
  /**
   * Get all payments with filtering and pagination
   */
  async getAllPayments(filters: {
    status?: PaymentStatus;
    method?: PaymentMethod;
    date_from?: string;
    date_to?: string;
  } = {}, options: ServiceOptions = {}): Promise<{
    payments: Payment[];
    pagination: {
      total: number;
      limit: number;
      offset: number;
      hasMore: boolean;
    };
  }> {
    const { limit = 50, offset = 0 } = options;
    const { status, method, date_from, date_to } = filters;
    
    let query = `SELECT *,
      (SELECT invoice_number FROM invoices WHERE invoices.id = payments.invoice_id) as invoice_number
      FROM payments`;
    const conditions: string[] = [];
    const params: (string | number | null | boolean)[] = [];
    
    if (status) {
      conditions.push('status = ?');
      params.push(status);
    }
    
    if (method) {
      conditions.push('method = ?');
      params.push(method);
    }
    
    if (date_from) {
      conditions.push('date >= ?');
      params.push(date_from);
    }
    
    if (date_to) {
      conditions.push('date <= ?');
      params.push(date_to);
    }
    
    if (conditions.length > 0) {
      query += ' WHERE ' + conditions.join(' AND ');
    }
    
    query += ' ORDER BY date DESC, created_at DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);
    
    const payments = await databaseService.getMany<Payment>(query, params);

    // Get total count for pagination
    let countQuery = 'SELECT COUNT(*) as count FROM payments';
    if (conditions.length > 0) {
      countQuery += ' WHERE ' + conditions.join(' AND ');
    }

    const totalResult = await databaseService.getOne<{count: number}>(countQuery, params.slice(0, -2));
    const total = totalResult?.count || 0;
    
    return {
      payments,
      pagination: {
        total,
        limit,
        offset,
        hasMore: total > offset + limit
      }
    };
  }

  /** The invoice an imported row names. */
  async idOfInvoiceNumber(invoiceNumber: string): Promise<number> {
    const invoice = await databaseService.getOne<{ id: number }>(
      'SELECT id FROM invoices WHERE invoice_number = ? AND deleted_at IS NULL', [invoiceNumber]
    );
    if (!invoice) throw new Error(`No invoice numbered ${invoiceNumber}`);
    return invoice.id;
  }

  /**
   * Get payment by ID
   */
  async getPaymentById(id: number): Promise<Payment | null> {
    if (!id || typeof id !== 'number') {
      throw new Error('Valid payment ID is required');
    }

    return databaseService.getOne<Payment>('SELECT * FROM payments WHERE id = ?', [id]);
  }

  /**
   * Create new payment
   */
  async createPayment(paymentData: {
    date: string;
    client_name: string;
    invoice_id?: number;
    amount: number;
    method: PaymentMethod;
    reference?: string;
    description?: string;
    status?: PaymentStatus;
    stripe_payment_id?: string;
    refunded_date?: string;
    not_income?: boolean;
  }, { retireLinks = !paymentData?.stripe_payment_id, alreadyTaken = !!paymentData?.stripe_payment_id }: {
    retireLinks?: boolean;
    /** Money a processor has already collected is recorded whatever is owed. */
    alreadyTaken?: boolean;
  } = {}): Promise<number> {
    if (!paymentData || !paymentData.date || !paymentData.client_name || !paymentData.amount || !paymentData.method) {
      throw new Error('Invalid payment data - date, client_name, amount, and method are required');
    }

    // Validate required fields
    if (typeof paymentData.amount !== 'number' || toCents(paymentData.amount) <= 0) {
      throw new Error('Amount must be a positive number');
    }
    const amount = toCents(paymentData.amount);

    if (!paymentData.client_name || typeof paymentData.client_name !== 'string') {
      throw new Error('Valid client name is required');
    }

    if (!paymentData.date || typeof paymentData.date !== 'string') {
      throw new Error('Valid payment date is required');
    }

    // Validate date format
    if (!this.isValidDate(paymentData.date)) {
      throw new Error('Invalid date format');
    }

    assertKnown(paymentData.status, paymentData.method);

    const refundedDate = paymentData.status === 'refunded' ? paymentData.refunded_date ?? null : null;
    if (paymentData.status === 'refunded' && !refundedDate) throw new Error(REFUND_DATE_REQUIRED);
    this.assertRefundDate(refundedDate, paymentData.date);

    // Validate invoice exists if invoice_id provided
    if (paymentData.invoice_id && !(await databaseService.exists('invoices', 'id', paymentData.invoice_id))) {
      throw new Error('Specified invoice does not exist');
    }

    // Money against an invoice is that sale being paid.
    const notIncome = !paymentData.invoice_id && !!paymentData.not_income;

    const paymentId = await this.settling(async () => {
    if (paymentData.invoice_id && !alreadyTaken && (paymentData.status ?? 'received') === 'received') {
      await assertPayable(paymentData.invoice_id, amount);
    }

    await assertOpen(
      isMoney(paymentData.status ?? 'received') ? await unrecordedFigures(paymentData.invoice_id) : [],
      paymentFigures({ ...paymentData, amount, refunded_date: refundedDate, not_income: notIncome })
    );

    // Get next payment ID
    const nextId = await databaseService.getNextSequence('payments');

    // Prepare payment data
    const now = utcNow();
    const paymentRecord = {
      id: nextId,
      date: paymentData.date,
      client_name: paymentData.client_name,
      invoice_id: paymentData.invoice_id || null,
      amount,
      method: paymentData.method,
      reference: paymentData.reference || null,
      description: paymentData.description || '',
      status: paymentData.status || 'received',
      // Set only for payments Stripe told us about. It is what makes webhook
      // reconciliation idempotent — Stripe retries an event until it is
      // acknowledged, and the same charge must not book twice.
      stripe_payment_id: paymentData.stripe_payment_id || null,
      refunded_date: refundedDate,
      not_income: notIncome ? 1 : 0,
      created_at: now,
      updated_at: now
    };

    // Create payment
    await databaseService.executeQuery(`
      INSERT INTO payments (
        id, date, client_name, invoice_id, amount, method, reference,
        description, status, stripe_payment_id, refunded_date, not_income, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      paymentRecord.id, paymentRecord.date, paymentRecord.client_name,
      paymentRecord.invoice_id, paymentRecord.amount, paymentRecord.method,
      paymentRecord.reference, paymentRecord.description, paymentRecord.status,
      paymentRecord.stripe_payment_id, paymentRecord.refunded_date, paymentRecord.not_income,
      paymentRecord.created_at, paymentRecord.updated_at
    ]);

    return {
      result: nextId,
      invoiceIds: paymentRecord.status === 'received' ? [paymentRecord.invoice_id] : []
    };
    // The Stripe webhook retires the link itself, outside its transaction.
    }, retireLinks);

    return paymentId;
  }

  /**
   * Change payments and recompute the invoices they touch, atomically.
   */
  private async settling<T>(
    change: () => Promise<{ result: T; invoiceIds: Array<number | null | undefined> }>,
    retireLinks = true
  ): Promise<T> {
    const { result, touched } = await databaseService.withTransaction(async () => {
      const { result, invoiceIds } = await change();
      const touched = [...new Set(invoiceIds)].filter((id): id is number => !!id);
      for (const invoiceId of touched) await settleInvoice(invoiceId);
      return { result, touched };
    });

    // A link charges what was owed when it was made, which is no longer right.
    if (retireLinks) {
      for (const invoiceId of touched) await stripeService.retirePaymentLink(invoiceId);
    }

    return result;
  }

  /**
   * Update payment
   */
  async updatePayment(id: number, paymentData: Partial<{
    date: string;
    client_name: string;
    invoice_id: number;
    amount: number;
    method: PaymentMethod;
    reference: string;
    description: string;
    status: PaymentStatus;
    refunded_date: string;
    not_income: boolean;
  }>, { retireLinks = true, alreadyTaken = false }: { retireLinks?: boolean; alreadyTaken?: boolean } = {}): Promise<number> {
    if (!id || typeof id !== 'number') {
      throw new Error('Valid payment ID is required');
    }

    if (!paymentData || typeof paymentData !== 'object') {
      throw new Error('Payment data is required');
    }

    // Check if payment exists
    const existingPayment = await this.getPaymentById(id);
    if (!existingPayment) {
      throw new Error('Payment not found');
    }

    // Validate amount if provided
    if (paymentData.amount !== undefined && 
        (typeof paymentData.amount !== 'number' || toCents(paymentData.amount) <= 0)) {
      throw new Error('Amount must be a positive number');
    }

    // Validate date if provided
    if (paymentData.date && !this.isValidDate(paymentData.date)) {
      throw new Error('Invalid date format');
    }

    // Validate invoice exists if invoice_id provided
    if (paymentData.invoice_id && !(await databaseService.exists('invoices', 'id', paymentData.invoice_id))) {
      throw new Error('Specified invoice does not exist');
    }

    assertKnown(paymentData.status, paymentData.method);

    // Filter allowed fields
    const allowedFields = [
      'date', 'client_name', 'invoice_id', 'amount', 'method', 
      'reference', 'description', 'status'
    ];
    
    const updateData: Record<string, unknown> = {};
    allowedFields.forEach(field => {
      if (paymentData[field as keyof typeof paymentData] !== undefined) {
        updateData[field] = paymentData[field as keyof typeof paymentData];
      }
    });
    if (paymentData.amount !== undefined) updateData.amount = toCents(paymentData.amount);

    const againstInvoice = paymentData.invoice_id !== undefined ? paymentData.invoice_id : existingPayment.invoice_id;
    if (againstInvoice) {
      if (existingPayment.not_income) updateData.not_income = 0;
    } else if (paymentData.not_income !== undefined) {
      updateData.not_income = paymentData.not_income ? 1 : 0;
    }

    const status = paymentData.status ?? existingPayment.status;
    if (status === 'refunded') {
      // Money that was in the books goes out today unless told otherwise.
      const refundedDate = paymentData.refunded_date
        ?? (existingPayment.status === 'received' ? await companyToday() : undefined);
      if (refundedDate) updateData.refunded_date = refundedDate;
      // A refund from before this rule may still be edited without one.
      else if (existingPayment.status !== 'refunded') throw new Error(REFUND_DATE_REQUIRED);
    } else if (existingPayment.status === 'refunded') {
      updateData.refunded_date = null;
    }

    if (Object.keys(updateData).length === 0) {
      throw new Error('No valid fields to update');
    }

    if (status === 'refunded') {
      this.assertRefundDate(
        (updateData.refunded_date as string | undefined) ?? existingPayment.refunded_date ?? null,
        paymentData.date ?? existingPayment.date
      );
    }

    const invoiceId = paymentData.invoice_id !== undefined ? paymentData.invoice_id : existingPayment.invoice_id;
    const countedBefore = existingPayment.status === 'received' ? Number(existingPayment.amount) : 0;
    const countedAfter = status === 'received' ? toCents(Number(paymentData.amount ?? existingPayment.amount)) : 0;
    const moneyMoved = countedBefore !== countedAfter
      || (countedAfter > 0 && invoiceId !== existingPayment.invoice_id);

    const addsMoney = countedAfter > countedBefore || (countedAfter > 0 && invoiceId !== existingPayment.invoice_id);

    return this.settling(async () => {
      if (invoiceId && addsMoney && !alreadyTaken) await assertPayable(invoiceId, countedAfter, id);
      // Empty when this payment already counts against that invoice.
      const replaced = isMoney(status) ? await unrecordedFigures(invoiceId) : [];
      await assertOpen(
        [...paymentFigures(existingPayment), ...replaced],
        paymentFigures({ ...existingPayment, ...updateData })
      );
      const success = await databaseService.updateRecord('payments', id, updateData);
      return {
        result: success ? 1 : 0,
        invoiceIds: moneyMoved ? [existingPayment.invoice_id, invoiceId] : []
      };
    }, retireLinks);
  }

  /**
   * Record money returned to the client, all of a payment or part of it.
   *
   * The receipt stays on the day it arrived and the refund counts on the day it
   * left, so a part splits the payment and both amounts stay in the books.
   */
  async refundPayment(
    id: number,
    refund: { amount: number; date: string; reference?: string; description?: string },
    { retireLinks = true, fromStripe = false }: { retireLinks?: boolean; fromStripe?: boolean } = {}
  ): Promise<number> {
    return this.settling(async () => {
      // Held before it is read, so two refunds cannot both take the same money.
      await databaseService.executeQuery('UPDATE payments SET updated_at = updated_at WHERE id = ?', [id]);
      const payment = await this.getPaymentById(id);
      if (!payment) {
        throw new Error('Payment not found');
      }
      if (payment.status !== 'received') {
        throw new Error('Only a received payment can be refunded');
      }
      // Stripe reports its own refunds, so one entered here would count twice.
      if (payment.stripe_payment_id && !fromStripe) {
        throw new Error('Stripe took this payment. Refund it in Stripe, and the refund is recorded here');
      }

      const held = Number(payment.amount);
      const amount = typeof refund.amount === 'number' ? toCents(refund.amount) : 0;
      if (amount <= 0 || amount > held + MONEY_TOLERANCE) {
        throw new Error(`Refund an amount between 0.01 and ${held.toFixed(2)}`);
      }
      if (typeof refund.date !== 'string') {
        throw new Error('A refund date is required');
      }
      this.assertRefundDate(refund.date, payment.date);

      const marked = {
        status: 'refunded' as const,
        refunded_date: refund.date,
        ...(refund.reference && { reference: refund.reference }),
        ...(refund.description && { description: refund.description })
      };
      const kept = toCents(held - amount);
      await assertOpen(paymentFigures(payment), [
        ...(kept > MONEY_TOLERANCE ? paymentFigures({ ...payment, amount: kept }) : []),
        ...paymentFigures({ ...payment, ...marked, amount: held - Math.max(kept, 0) })
      ]);

      if (kept <= MONEY_TOLERANCE) {
        await databaseService.updateRecord('payments', id, marked);
      } else {
        await databaseService.updateRecord('payments', id, { amount: kept });
        const now = utcNow();
        await databaseService.executeQuery(`
          INSERT INTO payments (
            id, date, client_name, invoice_id, amount, method, reference,
            description, status, refunded_date, not_income, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `, [
          await databaseService.getNextSequence('payments'), payment.date, payment.client_name,
          payment.invoice_id ?? null, amount, payment.method, refund.reference ?? payment.reference ?? null,
          refund.description ?? payment.description ?? '', 'refunded', refund.date, payment.not_income ? 1 : 0, now, now
        ]);
      }
      return { result: 1, invoiceIds: [payment.invoice_id] };
    }, retireLinks);
  }

  /**
   * Delete payment
   */
  async deletePayment(id: number): Promise<number> {
    if (!id || typeof id !== 'number') {
      throw new Error('Valid payment ID is required');
    }

    // Check if payment exists
    const existingPayment = await this.getPaymentById(id);
    if (!existingPayment) {
      throw new Error('Payment not found');
    }

    return this.settling(async () => {
      await assertOpen(paymentFigures(existingPayment), []);
      const success = await databaseService.deleteById('payments', id);
      return {
        result: success ? 1 : 0,
        invoiceIds: existingPayment.status === 'received' ? [existingPayment.invoice_id] : []
      };
    });
  }

  /**
   * Bulk delete payments
   */
  async bulkDeletePayments(paymentIds: number[]): Promise<number> {
    if (!paymentIds || !Array.isArray(paymentIds) || paymentIds.length === 0) {
      throw new Error('payment_ids must be a non-empty array');
    }

    if (paymentIds.length > 500) {
      throw new Error('Maximum 500 payments can be deleted at once');
    }

    // Validate all IDs are numbers
    paymentIds.forEach(id => {
      if (!id || typeof id !== 'number') {
        throw new Error('All payment IDs must be valid numbers');
      }
    });

    // Validate all payment IDs exist
    const placeholders = paymentIds.map(() => '?').join(',');
    const existingPayments = await databaseService.getMany<Payment>(
      `SELECT * FROM payments WHERE id IN (${placeholders})`,
      paymentIds
    );

    if (existingPayments.length !== paymentIds.length) {
      throw new Error('One or more payment IDs not found');
    }

    // Delete all payments
    return this.settling(async () => {
      await assertOpen(existingPayments.flatMap(paymentFigures), []);
      const result = await databaseService.executeQuery(
        `DELETE FROM payments WHERE id IN (${placeholders})`,
        paymentIds
      );
      return {
        result: result.changes,
        invoiceIds: existingPayments
          .filter(payment => payment.status === 'received')
          .map(payment => payment.invoice_id)
      };
    });
  }

  /**
   * Get payment statistics
   */
  async getPaymentStats(filters: {
    year?: string;
    month?: string;
  } = {}): Promise<{
    summary: {
      total_payments: number;
      total_amount: number;
      average_amount: number;
      received_count: number;
      pending_count: number;
      failed_count: number;
      refunded_count: number;
      received_amount: number;
      pending_amount: number;
    };
    methods: Array<{
      method: PaymentMethod;
      count: number;
      total_amount: number;
      average_amount: number;
    }>;
    monthlyTrends: Array<{
      month: string;
      count: number;
      total_amount: number;
    }>;
  }> {
    const { year, month } = filters;
    
    // SQLite's strftime has no MySQL counterpart, and the two spell relative
    // dates differently. Both come from the dialect so the monthly buckets carry
    // identical keys on either backend — the frontend indexes the payload by them.
    const monthOf = databaseService.dialect.formatMonth('date');
    const lastYear = databaseService.dialect.todayMinus(12, 'month');

    let dateFilter = '';
    const params: (string | number | null | boolean)[] = [];

    if (year) {
      if (month) {
        dateFilter = `WHERE ${monthOf} = ?`;
        params.push(`${year}-${month.padStart(2, '0')}`);
      } else {
        dateFilter = `WHERE ${databaseService.dialect.formatYear('date')} = ?`;
        params.push(year);
      }
    }
    
    // Independent reads: summary, method breakdown, and monthly trends
    const [summaryStats, methodStats, monthlyTrends] = await Promise.all([
      databaseService.getOne<{
        total_payments: number;
        total_amount: number;
        average_amount: number;
        received_count: number;
        pending_count: number;
        failed_count: number;
        refunded_count: number;
        received_amount: number;
        pending_amount: number;
      }>(`
        SELECT
          COUNT(*) as total_payments,
          SUM(amount) as total_amount,
          AVG(amount) as average_amount,
          COUNT(CASE WHEN status = 'received' THEN 1 END) as received_count,
          COUNT(CASE WHEN status = 'pending' THEN 1 END) as pending_count,
          COUNT(CASE WHEN status = 'failed' THEN 1 END) as failed_count,
          COUNT(CASE WHEN status = 'refunded' THEN 1 END) as refunded_count,
          SUM(CASE WHEN status = 'received' THEN amount ELSE 0 END) as received_amount,
          SUM(CASE WHEN status = 'pending' THEN amount ELSE 0 END) as pending_amount
        FROM payments ${dateFilter}
      `, params),
      databaseService.getMany<{
        method: PaymentMethod;
        count: number;
        total_amount: number;
        average_amount: number;
      }>(`
        SELECT
          method,
          COUNT(*) as count,
          SUM(amount) as total_amount,
          AVG(amount) as average_amount
        FROM payments ${dateFilter}
        GROUP BY method
        ORDER BY total_amount DESC
      `, params),
      databaseService.getMany<{
        month: string;
        count: number;
        total_amount: number;
      }>(`
        SELECT
          ${monthOf} as month,
          COUNT(*) as count,
          SUM(amount) as total_amount
        FROM payments
        WHERE date >= ${lastYear}
        GROUP BY ${monthOf}
        ORDER BY month ASC
      `)
    ]);

    return {
      summary: summaryStats || {
        total_payments: 0,
        total_amount: 0,
        average_amount: 0,
        received_count: 0,
        pending_count: 0,
        failed_count: 0,
        refunded_count: 0,
        received_amount: 0,
        pending_amount: 0
      },
      methods: methodStats,
      monthlyTrends
    };
  }

  /**
   * Get payments by invoice ID
   */
  async getPaymentsByInvoiceId(invoiceId: number, options: ServiceOptions = {}): Promise<Payment[]> {
    if (!invoiceId || typeof invoiceId !== 'number') {
      throw new Error('Valid invoice ID is required');
    }

    const { limit = 100, offset = 0 } = options;

    return databaseService.getMany<Payment>(`
      SELECT * FROM payments 
      WHERE invoice_id = ? 
      ORDER BY date DESC 
      LIMIT ? OFFSET ?
    `, [invoiceId, limit, offset]);
  }

  /**
   * Get payments by client name
   */
  async getPaymentsByClientName(clientName: string, options: ServiceOptions = {}): Promise<Payment[]> {
    if (!clientName || typeof clientName !== 'string') {
      throw new Error('Valid client name is required');
    }

    const { limit = 100, offset = 0 } = options;

    return databaseService.getMany<Payment>(`
      SELECT * FROM payments 
      WHERE client_name LIKE ? 
      ORDER BY date DESC 
      LIMIT ? OFFSET ?
    `, [`%${clientName}%`, limit, offset]);
  }

  /**
   * Get payments by date range
   */
  async getPaymentsByDateRange(
    startDate: string, 
    endDate: string, 
    options: ServiceOptions = {}
  ): Promise<{
    payments: Payment[];
    summary: {
      count: number;
      total_amount: number;
      average_amount: number;
    };
  }> {
    if (!startDate || !endDate) {
      throw new Error('start_date and end_date are required');
    }

    if (!this.isValidDate(startDate) || !this.isValidDate(endDate)) {
      throw new Error('Invalid date format');
    }

    const { limit = 100, offset = 0 } = options;

    const [payments, summaryResult] = await Promise.all([
      databaseService.getMany<Payment>(`
        SELECT * FROM payments
        WHERE date BETWEEN ? AND ?
        ORDER BY date DESC, created_at DESC
        LIMIT ? OFFSET ?
      `, [startDate, endDate, limit, offset]),
      databaseService.getOne<{
        count: number;
        total_amount: number;
        average_amount: number;
      }>(`
        SELECT
          COUNT(*) as count,
          SUM(amount) as total_amount,
          AVG(amount) as average_amount
        FROM payments
        WHERE date BETWEEN ? AND ?
      `, [startDate, endDate])
    ]);

    const summary = summaryResult || {
      count: 0,
      total_amount: 0,
      average_amount: 0
    };

    return {
      payments,
      summary
    };
  }

  /**
   * Get recent payments
   */
  async getRecentPayments(limit: number = 10): Promise<Payment[]> {
    if (typeof limit !== 'number' || limit < 1) {
      limit = 10;
    }

    return databaseService.getMany<Payment>(`
      SELECT * FROM payments
      ORDER BY date DESC, created_at DESC
      LIMIT ?
    `, [limit]);
  }

  /**
   * Get total payments amount
   */
  async getTotalPaymentsAmount(filters: {
    status?: PaymentStatus;
    method?: PaymentMethod;
    date_from?: string;
    date_to?: string;
  } = {}): Promise<number> {
    const { status, method, date_from, date_to } = filters;
    
    let query = 'SELECT SUM(amount) as total FROM payments';
    const conditions: string[] = [];
    const params: (string | number | null | boolean)[] = [];
    
    if (status) {
      conditions.push('status = ?');
      params.push(status);
    }
    
    if (method) {
      conditions.push('method = ?');
      params.push(method);
    }
    
    if (date_from) {
      conditions.push('date >= ?');
      params.push(date_from);
    }
    
    if (date_to) {
      conditions.push('date <= ?');
      params.push(date_to);
    }
    
    if (conditions.length > 0) {
      query += ' WHERE ' + conditions.join(' AND ');
    }
    
    const result = await databaseService.getOne<{total: number}>(query, params);
    return result?.total || 0;
  }

  /**
   * Update payment status
   */
  async updatePaymentStatus(id: number, status: PaymentStatus): Promise<number> {
    if (!status || !PAYMENT_STATUSES.includes(status)) {
      throw new Error('Invalid status. Must be received, pending, failed, or refunded');
    }

    return this.updatePayment(id, { status });
  }

  /**
   * Get payment methods statistics
   */
  async getPaymentMethodsStats(): Promise<Array<{
    method: PaymentMethod;
    count: number;
    total_amount: number;
    average_amount: number;
    last_used: string;
  }>> {
    return databaseService.getMany<{
      method: PaymentMethod;
      count: number;
      total_amount: number;
      average_amount: number;
      last_used: string;
    }>(`
      SELECT 
        method,
        COUNT(*) as count,
        SUM(amount) as total_amount,
        AVG(amount) as average_amount,
        MAX(date) as last_used
      FROM payments
      GROUP BY method
      ORDER BY count DESC
    `);
  }

  /**
   * Search payments
   */
  async searchPayments(searchTerm: string, options: ServiceOptions = {}): Promise<{
    payments: Payment[];
    pagination: {
      total: number;
      limit: number;
      offset: number;
      hasMore: boolean;
    };
  }> {
    if (!searchTerm || typeof searchTerm !== 'string' || searchTerm.trim().length < 2) {
      return {
        payments: [],
        pagination: {
          total: 0,
          limit: options.limit || 10,
          offset: options.offset || 0,
          hasMore: false
        }
      };
    }

    const { limit = 50, offset = 0 } = options;
    const searchPattern = `%${searchTerm.trim()}%`;

    const payments = await databaseService.getMany<Payment>(`
      SELECT * FROM payments
      WHERE (reference LIKE ? OR description LIKE ? OR client_name LIKE ?)
      ORDER BY
        CASE
          WHEN reference = ? THEN 1
          WHEN client_name = ? THEN 2
          ELSE 3
        END,
        date DESC
      LIMIT ? OFFSET ?
    `, [
      searchPattern, searchPattern, searchPattern,
      searchTerm, searchTerm,
      limit, offset
    ]);

    const totalResult = await databaseService.getOne<{count: number}>(`
      SELECT COUNT(*) as count FROM payments
      WHERE reference LIKE ? OR description LIKE ? OR client_name LIKE ?
    `, [searchPattern, searchPattern, searchPattern]);

    const total = totalResult?.count || 0;

    return {
      payments,
      pagination: {
        total,
        limit,
        offset,
        hasMore: total > offset + limit
      }
    };
  }

  /**
   * Check if payment exists
   */
  async paymentExists(id: number): Promise<boolean> {
    if (!id || typeof id !== 'number') {
      return false;
    }

    return databaseService.exists('payments', 'id', id);
  }

  /** A refund day, where one is recorded, is a real day on or after the receipt. */
  private assertRefundDate(refundedDate: string | null, paymentDate: string): void {
    if (refundedDate === null) return;
    if (!this.isValidDate(refundedDate)) {
      throw new Error('Invalid date format');
    }
    if (refundedDate < paymentDate) {
      throw new Error('A refund cannot be dated before the payment it returns');
    }
  }

  /**
   * Validate date format
   */
  private isValidDate(dateString: string): boolean {
    return isCalendarDay(dateString);
  }
}

// Export singleton instance
export const paymentService = new PaymentService();