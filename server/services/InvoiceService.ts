// Invoice Service - Domain-specific service for invoice operations
// Handles all invoice-related business logic and database operations

import jwt from 'jsonwebtoken';
import { databaseService } from '../core/DatabaseService.js';
import { authConfig } from '../config/index.js';
import { type ServiceOptions, type InvoiceWithClient, type InvoiceStatus } from '../types/index.js';
import { type PublicInvoiceDisplay, type PublicInvoiceTokenPayload } from '../types/invoice.types.js';
import { invoiceNumberService } from './InvoiceNumberService.js';
import { stripeService } from './StripeService.js';
import { amountReceived, balanceOwed, lockInvoice } from './invoiceSettlement.util.js';
import { assertOpen, paymentFigures, saleFigures } from './closedBooks.util.js';
import { paymentService } from './PaymentService.js';
import { asDocument, asListed } from './billedClient.util.js';
import { invoiceFigures, INVOICE_STATUSES, MONEY_TOLERANCE } from '../utils/invoiceRules.util.js';
import { isDeepStrictEqual } from 'node:util';
import { companyToday } from '../utils/companyDay.util.js';
import { epochToCalendarDay, isCalendarDay, toEpochMillis, utcNow } from '../utils/utcTime.util.js';

/**
 * `key` is a reserved word in MySQL, so the column is backticked — a quoting
 * form SQLite also accepts. One constant rather than three copies of the same
 * statement, which is how two of them would eventually drift apart.
 */
const SETTING_BY_KEY = 'SELECT value FROM settings WHERE `key` = ? AND category = ?';

/** Nothing left to collect. */
const isSettled = (status: InvoiceStatus | undefined): boolean =>
  status === 'paid' || status === 'cancelled';

/** What an invoice with money against it may no longer change. */
const FIGURES = [
  'invoice_number', 'client_id', 'amount', 'tax_amount', 'total_amount', 'shipping_amount',
  'issue_date', 'line_items', 'items', 'tax_rate_id', 'shipping_rate_id'
] as const;

/** Whether a submitted value says something different from the stored one. */
const differs = (stored: unknown, next: unknown): boolean => {
  const read = (value: unknown): unknown => {
    if (value === null || value === undefined || value === '') return null;
    if (typeof value === 'number') return value;
    const text = String(value);
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  };
  const a = read(stored);
  const b = read(next);
  // Recomputed money differs from the stored figure by float error at most.
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) > MONEY_TOLERANCE;
  return !isDeepStrictEqual(a, b);
};

const assertStatusChange = (from: InvoiceStatus, to: InvoiceStatus, received: number): void => {
  if (from === to) return;
  if (from === 'paid') {
    throw new Error('A paid invoice cannot change status; remove or refund its payment first');
  }
  if (to === 'draft') {
    throw new Error('An issued invoice cannot return to draft; cancel it instead');
  }
  if (to === 'cancelled' && received > MONEY_TOLERANCE) {
    throw new Error('Refund or remove the payments before cancelling this invoice');
  }
};

const assertKnownStatus = (status: string | undefined): void => {
  if (status && !INVOICE_STATUSES.includes(status as InvoiceStatus)) {
    throw new Error(`Unknown invoice status: ${status}`);
  }
};

/** Days are compared as text, so only one spelling of a day may be stored. */
const assertDays = (dates: { issue_date?: string; due_date?: string }): void => {
  for (const day of [dates.issue_date, dates.due_date]) {
    if (day && !isCalendarDay(day)) throw new Error('Invalid date format; use YYYY-MM-DD');
  }
};

/**
 * Invoice Service
 * Manages invoice-related operations with proper validation and security
 */
/** What the public page and its PDF show. Anything else stays here. */
const PUBLIC_INVOICE_FIELDS = [
  'id', 'invoice_number', 'issue_date', 'due_date', 'status', 'amount', 'total_amount', 'tax_amount',
  'shipping_amount', 'description', 'notes', 'line_items', 'client_name', 'client_company', 'client_email',
  'client_phone', 'client_address', 'client_city', 'client_state', 'client_zip', 'client_country'
] as const satisfies ReadonlyArray<keyof PublicInvoiceDisplay>;
const PUBLIC_COMPANY_FIELDS = [
  'companyName', 'email', 'phone', 'address', 'city', 'state', 'zipCode', 'brandingImage'
] as const;

/** The named fields of `source` that it has. */
const pick = <T extends object, K extends keyof T>(source: T, keys: readonly K[]): Pick<T, K> =>
  Object.fromEntries(keys.filter(key => key in source).map(key => [key, source[key]])) as Pick<T, K>;

export class InvoiceService {
  /**
   * Get all invoices with filtering and pagination
   */
  async getAllInvoices(filters: {
    status?: InvoiceStatus;
    client_id?: number;
    search?: string;
  } = {}, options: ServiceOptions = {}): Promise<{
    invoices: InvoiceWithClient[];
    pagination: {
      total: number;
      limit: number;
      offset: number;
      hasMore: boolean;
    };
  }> {
    const { limit = 50, offset = 0 } = options;
    const { status, client_id, search } = filters;
    
    let query = `
      SELECT i.*, c.name as client_name, c.email as client_email 
      FROM invoices i 
      LEFT JOIN clients c ON i.client_id = c.id
    `;
    
    const conditions: string[] = [];
    const params: (string | number | null | boolean)[] = [];
    
    if (status) {
      conditions.push('i.status = ?');
      params.push(status);
    }
    
    if (client_id) {
      conditions.push('i.client_id = ?');
      params.push(client_id);
    }

    if (search) {
      conditions.push('(i.invoice_number LIKE ? OR c.name LIKE ?)');
      params.push(`%${search}%`, `%${search}%`);
    }
    
    if (conditions.length > 0) {
      query += ' WHERE ' + conditions.join(' AND ');
    }
    
    query += ' ORDER BY i.created_at DESC LIMIT ? OFFSET ?';
    params.push(limit, offset);
    
    const invoices = await databaseService.getMany<InvoiceWithClient>(query, params);

    // Get total count for pagination
    let countQuery = 'SELECT COUNT(*) as count FROM invoices i LEFT JOIN clients c ON i.client_id = c.id';
    if (conditions.length > 0) {
      countQuery += ' WHERE ' + conditions.join(' AND ');
    }

    const totalResult = await databaseService.getOne<{count: number}>(countQuery, params.slice(0, -2));
    const total = totalResult?.count || 0;
    
    return {
      invoices: invoices.map(asListed),
      pagination: {
        total,
        limit,
        offset,
        hasMore: total > offset + limit
      }
    };
  }

  /**
   * Get invoice by ID with client details
   */
  async getInvoiceById(id: number): Promise<InvoiceWithClient | null> {
    if (!id || typeof id !== 'number') {
      throw new Error('Valid invoice ID is required');
    }

    const invoice = await databaseService.getOne<InvoiceWithClient>(`
      SELECT i.*, c.name as client_name, c.email as client_email, c.company as client_company,
             c.address as client_address, c.city as client_city, c.state as client_state,
             c.zipCode as client_zip, c.country as client_country, c.phone as client_phone
      FROM invoices i
      LEFT JOIN clients c ON i.client_id = c.id
      WHERE i.id = ?
    `, [id]);

    return invoice && asDocument(invoice);
  }

  /**
   * Get public invoice by ID with secure token validation
   */
  async getPublicInvoiceById(id: number, token: string): Promise<PublicInvoiceDisplay> {
    if (!token || !id) {
      throw new Error('Invalid or expired invoice link');
    }

    try {
      // Verify the token using JWT with expiration
      const decoded = jwt.verify(token, authConfig.jwtSecret) as PublicInvoiceTokenPayload;

      // Validate token payload
      if (!decoded.invoiceId || !decoded.type || decoded.type !== 'public_invoice') {
        throw new Error('Invalid or expired invoice link');
      }

      // Ensure token is for the requested invoice
      if (decoded.invoiceId !== id) {
        throw new Error('Invalid or expired invoice link');
      }

      // Get invoice with client details
      const invoice = await this.getInvoiceById(id);
      if (!invoice || invoice.deleted_at) {
        throw new Error('Invalid or expired invoice link');
      }

      // A link sent before links could be revoked carries no version.
      if ((decoded.version ?? 0) !== Number(invoice.public_link_version ?? 0)) {
        throw new Error('Invalid or expired invoice link');
      }

      // Get company settings for public display (independent reads)
      const [companySettings, invoiceTemplate, currencySettings, dateTimeSettings] = await Promise.all([
        databaseService.getOne<{value: string}>(SETTING_BY_KEY, ['company.company_settings', 'company']),
        databaseService.getOne<{value: string}>(SETTING_BY_KEY, ['appearance.invoice_template', 'appearance']),
        databaseService.getOne<{value: string}>(SETTING_BY_KEY, ['general.currency_format_settings', 'general']),
        databaseService.getOne<{value: string}>(SETTING_BY_KEY, ['general.date_time_settings', 'general'])
      ]);

      // Include settings in the response for public display
      return {
        ...pick(invoice, PUBLIC_INVOICE_FIELDS),
        companySettings: companySettings
          ? pick(JSON.parse(companySettings.value) as Record<string, unknown>, PUBLIC_COMPANY_FIELDS)
          : null,
        invoiceTemplate: invoiceTemplate?.value || 'modern-blue',
        currencySettings: currencySettings ? JSON.parse(currencySettings.value) : null,
        dateTimeSettings: dateTimeSettings ? JSON.parse(dateTimeSettings.value) : null
      };

    } catch {
      throw new Error('Invalid or expired invoice link');
    }
  }

  /**
   * Generate secure public token for invoice
   */
  async generatePublicInvoiceToken(id: number, publicUrl: string): Promise<{
    token: string;
    expiresIn: string;
    publicUrl: string;
  }> {
    if (!id || typeof id !== 'number') {
      throw new Error('Valid invoice ID is required');
    }

    // Verify invoice exists
    const invoice = await databaseService.getOne<{id: number; public_link_version: number}>(`
      SELECT i.id, i.public_link_version
      FROM invoices i
      WHERE i.id = ?
    `, [id]);

    if (!invoice) {
      throw new Error('Invoice not found');
    }

    // Generate secure token with expiration
    const tokenPayload = {
      invoiceId: id,
      type: 'public_invoice',
      version: Number(invoice.public_link_version ?? 0),
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + (30 * 24 * 60 * 60) // 30 days
    };

    const token = jwt.sign(tokenPayload, authConfig.jwtSecret);

    return {
      token,
      expiresIn: '30d',
      publicUrl: `${publicUrl}/invoice/${id}?token=${token}`
    };
  }

  /** End every public link already sent for this invoice. */
  async revokePublicLinks(id: number): Promise<void> {
    const result = await databaseService.executeQuery(
      `UPDATE invoices SET public_link_version = public_link_version + 1, updated_at = ${databaseService.dialect.now()}
       WHERE id = ?`,
      [id]
    );
    if (result.changes === 0) {
      throw new Error('Invoice not found');
    }
  }

  /**
   * Create new invoice
   */
  async createInvoice(invoiceData: {
    invoice_number?: string;  // Now optional - will be auto-generated if not provided
    client_id: number;
    design_template_id?: number;
    recurring_template_id?: number;
    amount: number;
    tax_amount?: number;
    total_amount?: number;
    status?: InvoiceStatus;
    due_date?: string;
    issue_date?: string;
    description?: string;
    items?: string;
    notes?: string;
    payment_terms?: string;
    stripe_invoice_id?: string;
    stripe_payment_intent_id?: string;
    type?: string;
    client_name?: string;
    client_email?: string;
    client_phone?: string;
    client_address?: string;
    line_items?: string;
    tax_rate_id?: number;
    shipping_amount?: number;
    shipping_rate_id?: number;
    email_status?: string;
    email_sent_at?: number;
    email_error?: string;
    last_email_attempt?: number;
  }): Promise<number> {
    if (!invoiceData || !invoiceData.client_id || !invoiceData.amount) {
      throw new Error('Invalid invoice data - client_id and amount are required');
    }
    assertDays(invoiceData);

    // Validate required fields
    if (typeof invoiceData.amount !== 'number' || invoiceData.amount < 0) {
      throw new Error('Valid invoice amount is required');
    }

    if (typeof invoiceData.client_id !== 'number') {
      throw new Error('Valid client ID is required');
    }

    // Check if client exists
    const clientExists = await databaseService.exists('clients', 'id', invoiceData.client_id);
    if (!clientExists) {
      throw new Error('Client not found');
    }

    // Checked before a number is taken, so a refusal does not use one up.
    const figures = invoiceFigures(invoiceData);
    await assertOpen([], saleFigures({
      ...figures,
      status: invoiceData.status || 'draft',
      issue_date: invoiceData.issue_date || epochToCalendarDay(utcNow())
    }));

    // Auto-generate invoice number if not provided
    let invoiceNumber = invoiceData.invoice_number;
    if (!invoiceNumber) {
      invoiceNumber = await invoiceNumberService.generateInvoiceNumber();
    } else {
      // Check if provided invoice number already exists
      const invoiceExists = await databaseService.exists('invoices', 'invoice_number', invoiceNumber);
      if (invoiceExists) {
        throw new Error('Invoice number already exists');
      }
    }

    assertKnownStatus(invoiceData.status);

    // Get next invoice ID
    const nextId = await databaseService.getNextSequence('invoices');
    
    // Prepare invoice data
    const now = utcNow();
    const invoiceRecord = {
      id: nextId,
      invoice_number: invoiceNumber,
      client_id: invoiceData.client_id,
      design_template_id: invoiceData.design_template_id || null,
      recurring_template_id: invoiceData.recurring_template_id || null,
      amount: figures.amount,
      tax_amount: figures.tax_amount,
      total_amount: figures.total_amount,
      status: invoiceData.status || 'draft',
      due_date: invoiceData.due_date || null,
      // Every report and list screen windows on issue_date now, not created_at
      // (see ReportService.ts and filtering.util.ts), and NULL compares false
      // against every range — a caller-omitted issue_date used to make the
      // invoice silently disappear from every report. The honest fallback is
      // the day the row was created, the same day it was windowed on before
      // this branch moved every query onto issue_date.
      issue_date: invoiceData.issue_date || epochToCalendarDay(now),
      description: invoiceData.description || '',
      items: invoiceData.items || null,
      notes: invoiceData.notes || '',
      payment_terms: invoiceData.payment_terms || '',
      stripe_invoice_id: invoiceData.stripe_invoice_id || null,
      stripe_payment_intent_id: invoiceData.stripe_payment_intent_id || null,
      type: invoiceData.type || 'one-time',
      client_name: invoiceData.client_name || null,
      client_email: invoiceData.client_email || null,
      client_phone: invoiceData.client_phone || null,
      client_address: invoiceData.client_address || null,
      line_items: invoiceData.line_items || null,
      tax_rate_id: invoiceData.tax_rate_id || null,
      shipping_amount: figures.shipping_amount,
      shipping_rate_id: invoiceData.shipping_rate_id || null,
      email_status: invoiceData.email_status || 'not_sent',
      email_sent_at: invoiceData.email_sent_at || null,
      email_error: invoiceData.email_error || null,
      last_email_attempt: invoiceData.last_email_attempt || null,
      created_at: now,
      updated_at: now
    };

    // Create invoice
    await databaseService.executeQuery(`
      INSERT INTO invoices (
        id, invoice_number, client_id, design_template_id, recurring_template_id, amount, tax_amount, total_amount,
        status, due_date, issue_date, description, items, notes, payment_terms,
        stripe_invoice_id, stripe_payment_intent_id, type, client_name, client_email,
        client_phone, client_address, line_items, tax_rate_id, shipping_amount,
        shipping_rate_id, email_status, email_sent_at, email_error, last_email_attempt,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      invoiceRecord.id, invoiceRecord.invoice_number, invoiceRecord.client_id,
      invoiceRecord.design_template_id, invoiceRecord.recurring_template_id, invoiceRecord.amount, invoiceRecord.tax_amount,
      invoiceRecord.total_amount, invoiceRecord.status, invoiceRecord.due_date,
      invoiceRecord.issue_date, invoiceRecord.description, invoiceRecord.items,
      invoiceRecord.notes, invoiceRecord.payment_terms, invoiceRecord.stripe_invoice_id,
      invoiceRecord.stripe_payment_intent_id, invoiceRecord.type, invoiceRecord.client_name,
      invoiceRecord.client_email, invoiceRecord.client_phone, invoiceRecord.client_address,
      invoiceRecord.line_items, invoiceRecord.tax_rate_id, invoiceRecord.shipping_amount,
      invoiceRecord.shipping_rate_id, invoiceRecord.email_status, invoiceRecord.email_sent_at,
      invoiceRecord.email_error, invoiceRecord.last_email_attempt, invoiceRecord.created_at,
      invoiceRecord.updated_at
    ]);

    return nextId;
  }

  /**
   * Update invoice
   */
  async updateInvoice(id: number, invoiceData: Partial<{
    invoice_number: string;
    client_id: number;
    design_template_id: number;
    recurring_template_id: number;
    amount: number;
    tax_amount: number;
    total_amount: number;
    status: InvoiceStatus;
    due_date: string;
    issue_date: string;
    /** The day the balance arrived, when this change marks the invoice paid. */
    paid_date: string;
    description: string;
    items: string;
    notes: string;
    payment_terms: string;
    stripe_invoice_id: string;
    stripe_payment_intent_id: string;
    type: string;
    client_name: string;
    client_email: string;
    client_phone: string;
    client_address: string;
    line_items: string;
    tax_rate_id: number;
    shipping_amount: number;
    shipping_rate_id: number;
    email_status: string;
    email_sent_at: number;
    email_error: string;
    last_email_attempt: number;
  }>): Promise<number> {
    if (!id || typeof id !== 'number') {
      throw new Error('Valid invoice ID is required');
    }

    if (!invoiceData || typeof invoiceData !== 'object') {
      throw new Error('Invoice data is required');
    }

    // Check if invoice exists
    const existingInvoice = await this.getInvoiceById(id);
    if (!existingInvoice) {
      throw new Error('Invoice not found');
    }

    // Validate amount if provided
    if (invoiceData.amount !== undefined && 
        (typeof invoiceData.amount !== 'number' || invoiceData.amount < 0)) {
      throw new Error('Valid invoice amount is required');
    }

    // If invoice number is being updated, check for duplicates
    if (invoiceData.invoice_number) {
      const numberExists = await databaseService.getOne<{id: number}>(
        'SELECT id FROM invoices WHERE invoice_number = ? AND id != ?',
        [invoiceData.invoice_number, id]
      );
      if (numberExists) {
        throw new Error('Another invoice with this number already exists');
      }
    }

    // If client_id is being updated, check if client exists
    if (invoiceData.client_id && !(await databaseService.exists('clients', 'id', invoiceData.client_id))) {
      throw new Error('Client not found');
    }

    assertDays(invoiceData);
    assertKnownStatus(invoiceData.status);
    if (invoiceData.status === 'paid' && existingInvoice.status === 'cancelled') {
      throw new Error('A cancelled invoice cannot be marked paid');
    }

    const received = await amountReceived(id);
    if (invoiceData.status) {
      assertStatusChange(existingInvoice.status, invoiceData.status, received);
    }

    const locked = existingInvoice.status === 'paid' || received > MONEY_TOLERANCE;
    if (locked) {
      const stored = existingInvoice as unknown as Record<string, unknown>;
      const changedFigure = FIGURES.find(field =>
        invoiceData[field] !== undefined && differs(stored[field], invoiceData[field]));
      if (changedFigure) {
        throw new Error(`This invoice has money recorded against it, so ${changedFigure} cannot change`);
      }
    }

    // Becoming paid books the balance, which only updateInvoiceStatus does.
    const becomesPaid = invoiceData.status === 'paid' && existingInvoice.status !== 'paid';

    // Filter allowed fields
    const allowedFields = [
      'invoice_number', 'client_id', 'design_template_id', 'recurring_template_id', 'amount', 'tax_amount',
      'total_amount', 'status', 'due_date', 'issue_date', 'description',
      'items', 'notes', 'payment_terms', 'stripe_invoice_id', 'stripe_payment_intent_id',
      'type', 'client_name', 'client_email', 'client_phone', 'client_address',
      'line_items', 'tax_rate_id', 'shipping_amount', 'shipping_rate_id',
      'email_status', 'email_sent_at', 'email_error', 'last_email_attempt'
    ];
    
    const updateData: Record<string, unknown> = {};
    allowedFields.forEach(field => {
      if (becomesPaid && field === 'status') return;
      if (invoiceData[field as keyof typeof invoiceData] !== undefined) {
        updateData[field] = invoiceData[field as keyof typeof invoiceData];
      }
    });

    if (Object.keys(updateData).length === 0) {
      if (becomesPaid) return this.updateInvoiceStatus(id, 'paid', invoiceData.paid_date);
      throw new Error('No valid fields to update');
    }

    // Figures are checked together, whichever of them were sent. Locked ones
    // were compared above and are unchanged.
    const sentFigures = (['amount', 'tax_amount', 'shipping_amount', 'total_amount', 'line_items'] as const)
      .some(field => updateData[field] !== undefined);
    if (sentFigures && !locked) {
      Object.assign(updateData, invoiceFigures({
        amount: invoiceData.amount ?? existingInvoice.amount,
        tax_amount: invoiceData.tax_amount ?? existingInvoice.tax_amount,
        shipping_amount: invoiceData.shipping_amount ?? existingInvoice.shipping_amount,
        total_amount: invoiceData.total_amount,
        line_items: invoiceData.line_items
      }));
    }

    // Saving an unpaid invoice again bills the client as they are now.
    if (invoiceData.client_id !== undefined && !locked) updateData.billed_to = null;

    await assertOpen(
      saleFigures(existingInvoice),
      saleFigures({ ...existingInvoice, ...updateData, ...(invoiceData.status && { status: invoiceData.status }) })
    );

    const success = await databaseService.updateRecord('invoices', id, updateData);

    const changed = { ...existingInvoice, ...updateData } as InvoiceWithClient;
    const charge = (invoice: InvoiceWithClient) => invoice.total_amount || invoice.amount;
    if (charge(changed) !== charge(existingInvoice) || isSettled(changed.status)) {
      await stripeService.retirePaymentLink(id);
    }

    if (becomesPaid) await this.updateInvoiceStatus(id, 'paid', invoiceData.paid_date);

    return success ? 1 : 0;
  }

  /**
   * Delete invoice
   */
  async deleteInvoice(id: number): Promise<number> {
    if (!id || typeof id !== 'number') {
      throw new Error('Valid invoice ID is required');
    }

    // Check if invoice exists and get status
    const invoice = await databaseService.getOne<{id: number; status: InvoiceStatus}>(
      'SELECT id, status FROM invoices WHERE id = ?',
      [id]
    );

    if (!invoice) {
      throw new Error('Invoice not found');
    }

    // An issued invoice is part of the books: it is cancelled, never removed.
    if (invoice.status !== 'draft') {
      throw new Error('Only draft invoices can be deleted; cancel an issued invoice instead');
    }
    if (await databaseService.getOne(
      'SELECT id FROM payments WHERE invoice_id = ? AND deleted_at IS NULL', [id]
    )) {
      throw new Error('This invoice has payments recorded against it and cannot be deleted');
    }

    // A live link would collect money for an invoice that no longer exists.
    await stripeService.retirePaymentLink(id);

    const success = await databaseService.deleteById('invoices', id);
    return success ? 1 : 0;
  }

  /**
   * Get invoice statistics
   */
  async getInvoiceStats(): Promise<{
    total_invoices: number;
    total_paid: number;
    total_pending: number;
    total_overdue: number;
    total_draft: number;
    average_amount: number;
    paid_count: number;
    pending_count: number;
    overdue_count: number;
    draft_count: number;
  }> {
    const stats = await databaseService.getOne<{
      total_invoices: number;
      total_paid: number;
      total_pending: number;
      total_overdue: number;
      total_draft: number;
      average_amount: number;
      paid_count: number;
      pending_count: number;
      overdue_count: number;
      draft_count: number;
    }>(`
      SELECT 
        COUNT(*) as total_invoices,
        SUM(CASE WHEN status = 'paid' THEN total_amount ELSE 0 END) as total_paid,
        SUM(CASE WHEN status = 'sent' THEN total_amount ELSE 0 END) as total_pending,
        SUM(CASE WHEN status = 'overdue' THEN total_amount ELSE 0 END) as total_overdue,
        SUM(CASE WHEN status = 'draft' THEN total_amount ELSE 0 END) as total_draft,
        AVG(total_amount) as average_amount,
        COUNT(CASE WHEN status = 'paid' THEN 1 END) as paid_count,
        COUNT(CASE WHEN status = 'sent' THEN 1 END) as pending_count,
        COUNT(CASE WHEN status = 'overdue' THEN 1 END) as overdue_count,
        COUNT(CASE WHEN status = 'draft' THEN 1 END) as draft_count
      FROM invoices
    `);

    return stats || {
      total_invoices: 0,
      total_paid: 0,
      total_pending: 0,
      total_overdue: 0,
      total_draft: 0,
      average_amount: 0,
      paid_count: 0,
      pending_count: 0,
      overdue_count: 0,
      draft_count: 0
    };
  }

  /**
   * Update invoice status
   */
  async updateInvoiceStatus(id: number, status: InvoiceStatus, paidOn?: string): Promise<number> {
    if (!id || typeof id !== 'number') {
      throw new Error('Valid invoice ID is required');
    }

    const validStatuses: InvoiceStatus[] = ['draft', 'sent', 'paid', 'overdue', 'cancelled'];
    if (!status || !validStatuses.includes(status)) {
      throw new Error('Invalid status');
    }

    const invoice = await this.getInvoiceById(id);
    if (!invoice) {
      throw new Error('Invoice not found');
    }
    assertStatusChange(invoice.status, status, await amountReceived(id));
    if (status === 'paid' && invoice.status === 'cancelled') {
      throw new Error('A cancelled invoice cannot be marked paid');
    }
    await assertOpen(saleFigures(invoice), saleFigures({ ...invoice, status }));
    if (paidOn) assertDays({ issue_date: paidOn });

    const changes = status === 'paid'
      // The browser sends its own day; a caller that sends none gets the company's.
      ? await this.payBalance(invoice, paidOn || await companyToday())
      : (await databaseService.executeQuery(`
          UPDATE invoices
          SET status = ?, updated_at = ${databaseService.dialect.now()}
          WHERE id = ?
        `, [status, id])).changes;

    if (isSettled(status)) {
      await stripeService.retirePaymentLink(id);
    }

    return changes;
  }

  /**
   * Mark an invoice paid and book whatever is still owed on it.
   *
   * The status is claimed first, so of several requests at once only one finds
   * the invoice unpaid and the money is booked once.
   */
  private async payBalance(invoice: InvoiceWithClient, day: string): Promise<number> {
    return databaseService.withTransaction(async () => {
      // Before any read, so a receipt landing at the same moment is waited for
      // and then counted.
      await lockInvoice(invoice.id);
      if (invoice.status !== 'paid') {
        const owing = await balanceOwed(invoice);
        await assertOpen([], paymentFigures({ date: day, amount: owing, invoice_id: invoice.id }));
      }

      const claimed = await databaseService.executeQuery(`
        UPDATE invoices
        SET status = 'paid', paid_date = ?, updated_at = ${databaseService.dialect.now()}
        WHERE id = ? AND status != 'paid'
      `, [day, invoice.id]);
      if (claimed.changes === 0) return 1;

      const owed = await balanceOwed(invoice);
      if (owed > MONEY_TOLERANCE) {
        await paymentService.createPayment({
          date: day,
          client_name: invoice.client_name || 'Unknown Client',
          invoice_id: invoice.id,
          amount: Math.round(owed * 100) / 100,
          method: 'bank_transfer',
          reference: `AUTO-${invoice.invoice_number}`,
          description: `Payment for ${invoice.invoice_number}`
        });
      }
      return claimed.changes;
    });
  }

  /**
   * Mark invoice as sent
   */
  async markInvoiceAsSent(id: number, emailSentAt?: string | number): Promise<number> {
    if (!id || typeof id !== 'number') {
      throw new Error('Valid invoice ID is required');
    }

    // Coerced, not trusted: the caller may pass anything, and a stray shape in
    // this column compares wrongly against every other timestamp in it.
    const sentAt = toEpochMillis(emailSentAt) ?? utcNow();

    // Sending a draft is what makes it a sale.
    const invoice = await this.getInvoiceById(id);
    if (invoice?.status === 'draft') {
      await assertOpen([], saleFigures({ ...invoice, status: 'sent' }));
    }

    const result = await databaseService.executeQuery(`
      UPDATE invoices
      SET status = CASE WHEN status IN ('paid', 'overdue', 'cancelled') THEN status ELSE 'sent' END, email_status = 'sent', email_sent_at = ?, updated_at = ${databaseService.dialect.now()}
      WHERE id = ?
    `, [sentAt, id]);

    return result.changes;
  }

  /**
   * Get overdue invoices
   */
  async getOverdueInvoices(): Promise<InvoiceWithClient[]> {
    const invoices = await databaseService.getMany<InvoiceWithClient>(`
      SELECT i.*, c.name as client_name, c.email as client_email
      FROM invoices i
      LEFT JOIN clients c ON i.client_id = c.id
      WHERE i.status IN ('sent', 'overdue') AND i.due_date < ?
      ORDER BY i.due_date ASC
    `, [await companyToday()]);

    return invoices.map(asListed);
  }

  /**
   * Get invoices by client ID
   */
  async getInvoicesByClientId(clientId: number, options: ServiceOptions = {}): Promise<InvoiceWithClient[]> {
    if (!clientId || typeof clientId !== 'number') {
      throw new Error('Valid client ID is required');
    }

    const { limit = 100, offset = 0 } = options;

    const invoices = await databaseService.getMany<InvoiceWithClient>(`
      SELECT i.*, c.name as client_name, c.email as client_email
      FROM invoices i
      LEFT JOIN clients c ON i.client_id = c.id
      WHERE i.client_id = ?
      ORDER BY i.created_at DESC
      LIMIT ? OFFSET ?
    `, [clientId, limit, offset]);

    return invoices.map(asListed);
  }

  /**
   * Get recent invoices
   */
  async getRecentInvoices(limit: number = 10): Promise<InvoiceWithClient[]> {
    if (typeof limit !== 'number' || limit < 1) {
      limit = 10;
    }

    const invoices = await databaseService.getMany<InvoiceWithClient>(`
      SELECT i.*, c.name as client_name, c.email as client_email
      FROM invoices i
      LEFT JOIN clients c ON i.client_id = c.id
      ORDER BY i.created_at DESC
      LIMIT ?
    `, [limit]);

    return invoices.map(asListed);
  }

  /**
   * Check if invoice exists
   */
  async invoiceExists(id: number): Promise<boolean> {
    if (!id || typeof id !== 'number') {
      return false;
    }

    return databaseService.exists('invoices', 'id', id);
  }

  /**
   * Check if invoice number exists
   */
  async invoiceNumberExists(invoiceNumber: string, excludeId?: number): Promise<boolean> {
    if (!invoiceNumber || typeof invoiceNumber !== 'string') {
      return false;
    }

    if (excludeId) {
      const result = await databaseService.getOne<{id: number}>(
        'SELECT id FROM invoices WHERE invoice_number = ? AND id != ?',
        [invoiceNumber, excludeId]
      );
      return !!result;
    }

    return databaseService.exists('invoices', 'invoice_number', invoiceNumber);
  }
}

// Export singleton instance
export const invoiceService = new InvoiceService();