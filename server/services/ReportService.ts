// Report Service - Domain-specific service for report management operations
// Handles all report-related business logic and database operations

import { databaseService } from '../core/DatabaseService.js';
import { buildPeriodBuckets, periodKeyFor } from '../utils/reportPeriods.util.js';
import { BILLABLE_STATUSES, isBillable, revenueOf } from '../utils/invoiceRules.util.js';
import { noMoneyRecorded } from './closedBooks.util.js';
import { utcDayEnd, utcDayStart, utcNow } from '../utils/utcTime.util.js';
import { buildTaxYear, toCents, type IncomeEntry, type TaxExpense } from '../utils/taxYear.util.js';
import { isProfitCost } from '../shared/scheduleC.util.js';
import { asListed } from './billedClient.util.js';
import { saleAdjustments, type SettledPayment } from './refundDeductions.util.js';
import {
  type Client,
  type Expense,
  type InvoiceWithClient,
  type ClientReportData,
  type ClientReportEntry,
  type ExpenseReportData,
  type InvoiceReportData,
  type ProfitLossReportData,
  type RevenueEntry,
  type TaxYearReportData
} from '../types/index.js';

export interface ReportData {
  name: string;
  type: string;
  date_range_start?: string;
  date_range_end?: string;
  data?: unknown;
}

export interface DatabaseReport {
  id: number;
  name: string;
  type: string;
  date_range_start: string;
  date_range_end: string;
  data: string | null;
  /** Epoch milliseconds; `date_range_*` above are calendar days. */
  created_at: number;
}

/**
 * A report row whose `data` column has been JSON-parsed
 */
export interface ParsedReport extends Omit<DatabaseReport, 'data'> {
  data: unknown;
}

/**
 * The instant bounds of a report's day range.
 *
 * A report is asked for in calendar days — `2026-01-01` to `2026-01-31` — and
 * every column it filters holds epoch milliseconds. Binding the days directly
 * is not an error in either engine, it is a wrong-answer bug: SQLite orders all
 * numbers below all text, so `created_at >= '2026-01-01'` matches nothing;
 * MySQL coerces the string to 2026, so it matches everything. See `utcDayStart`.
 *
 * An unparseable edge widens to that end of time rather than throwing, so a
 * malformed range shows too much and is noticed, instead of showing nothing and
 * reading as a month with no invoices.
 */
const instantRange = (startDate: string, endDate: string): [number, number] => [
  utcDayStart(startDate) ?? 0,
  utcDayEnd(endDate) ?? Number.MAX_SAFE_INTEGER
];

const toNumber = (value: unknown): number => {
  if (value === null || value === undefined) return 0;
  const num = typeof value === 'string' ? parseFloat(value) : Number(value);
  return isNaN(num) ? 0 : num;
};

/** A rejected expense was never a cost. */
const isCost = (expense: Expense): boolean => expense.status !== 'rejected';

interface PaymentRow extends Pick<IncomeEntry, 'date' | 'amount' | 'client_name' | 'invoice_number' | 'reference' | 'method'> {
  net: number | null;
  tax: number | null;
  gross: number | null;
}

/** A payment's share of revenue: the invoice's sales tax comes out in proportion. */
const earned = ({ amount, net, tax, gross, ...entry }: PaymentRow): IncomeEntry => {
  const total = toNumber(gross);
  const share = total > 0 ? revenueOf({ amount: net, tax_amount: tax, total_amount: total }) / total : 1;
  return { ...entry, amount: toCents(toNumber(amount) * share), received: toNumber(amount) };
};

const PAYMENT_ROWS = `
  SELECT p.amount, p.client_name, p.reference, p.method, i.invoice_number,
  i.amount as net, i.tax_amount as tax, i.total_amount as gross`;
const FROM_PAYMENTS = 'FROM payments p LEFT JOIN invoices i ON p.invoice_id = i.id';

type Billed = Parameters<typeof revenueOf>[0] & { id: number; status: string };

/**
 * How an invoice's revenue divides into collected and still owed. A part payment
 * collects its share; an invoice marked paid is collected whatever is on record.
 */
const collection = async () => {
  const rows = await databaseService.getMany<{ invoice_id: number; received: number }>(`
    SELECT invoice_id, SUM(amount) as received FROM payments
    WHERE status = 'received' AND invoice_id IS NOT NULL AND deleted_at IS NULL
    GROUP BY invoice_id
  `);
  const received = new Map(rows.map(row => [row.invoice_id, toNumber(row.received)]));
  const collected = (invoice: Billed): number => {
    const revenue = revenueOf(invoice);
    if (invoice.status === 'paid') return revenue;
    const total = toNumber(invoice.total_amount) || toNumber(invoice.amount);
    return total > 0 ? toCents(revenue * Math.min(1, (received.get(invoice.id) ?? 0) / total)) : 0;
  };
  const sum = (invoices: Billed[], of: (invoice: Billed) => number): number =>
    toCents(invoices.reduce((total, invoice) => total + of(invoice), 0));
  const owed = (invoice: Billed): number => revenueOf(invoice) - collected(invoice);

  return {
    paid: (invoices: Billed[]) => sum(invoices, collected),
    pending: (invoices: Billed[]) => sum(invoices, owed),
    overdue: (invoices: Billed[]) => sum(invoices.filter(invoice => invoice.status === 'overdue'), owed)
  };
};

/**
 * Money received between two days, without the sales tax it carried. A refund
 * counts against the day it went back, not the day the money arrived.
 *
 * An invoice recorded as paid with no payment row behind it, as books kept
 * before payments settled invoices can be, counts on the day it was paid.
 */
const cashEntries = async (startDate: string, endDate: string): Promise<IncomeEntry[]> => {
  const [receipts, refunds, unrecorded] = await Promise.all([
    databaseService.getMany<PaymentRow>(`
      ${PAYMENT_ROWS}, p.date as date ${FROM_PAYMENTS}
      WHERE (p.status = 'received' OR (p.status = 'refunded' AND p.refunded_date IS NOT NULL))
      AND p.not_income = 0 AND p.deleted_at IS NULL AND p.date >= ? AND p.date <= ?
    `, [startDate, endDate]),
    databaseService.getMany<PaymentRow>(`
      ${PAYMENT_ROWS}, p.refunded_date as date ${FROM_PAYMENTS}
      WHERE p.status = 'refunded' AND p.not_income = 0 AND p.deleted_at IS NULL
      AND p.refunded_date >= ? AND p.refunded_date <= ?
    `, [startDate, endDate]),
    databaseService.getMany<InvoiceWithClient & { date: string }>(`
      SELECT i.*, c.name as client_name, COALESCE(i.paid_date, i.issue_date) as date
      FROM invoices i
      LEFT JOIN clients c ON i.client_id = c.id
      WHERE i.status = 'paid' AND i.deleted_at IS NULL
      AND COALESCE(i.paid_date, i.issue_date) >= ? AND COALESCE(i.paid_date, i.issue_date) <= ?
      AND ${noMoneyRecorded('i')}
    `, [startDate, endDate])
  ]);

  return [
    ...receipts.map(earned),
    ...refunds.map(paidBack),
    ...unrecorded.map(invoice => billedEntry(invoice, invoice.date))
  ];
};

const paidBack = (row: PaymentRow): IncomeEntry => {
  const entry = earned(row);
  return { ...entry, amount: -entry.amount, received: -entry.received };
};

/**
 * Sales by the day they were billed, less what refunds took back out of them. A
 * refund on an invoice later cancelled is left out: the sale is already gone.
 */
const accrualEntries = async (startDate: string, endDate: string): Promise<IncomeEntry[]> => {
  const [sales, payments] = await Promise.all([
    billedInvoices(startDate, endDate),
    databaseService.getMany<PaymentRow & SettledPayment>(`
      ${PAYMENT_ROWS}, COALESCE(NULLIF(i.total_amount, 0), i.amount) as total,
      p.invoice_id, p.status, p.date as date, p.refunded_date ${FROM_PAYMENTS}
      WHERE p.deleted_at IS NULL AND i.deleted_at IS NULL
      AND i.status IN (${BILLABLE_STATUSES.map(() => '?').join(', ')})
      AND (p.status = 'received' OR (p.status = 'refunded' AND p.refunded_date IS NOT NULL))
      AND EXISTS (
        SELECT 1 FROM payments r WHERE r.invoice_id = p.invoice_id AND r.status = 'refunded'
        AND r.refunded_date <= ? AND r.deleted_at IS NULL
      )
      ORDER BY p.id
    `, [...BILLABLE_STATUSES, endDate])
  ]);

  const adjustments = saleAdjustments(payments)
    .filter(({ day }) => day >= startDate && day <= endDate)
    .map(({ payment: { invoice_id: _id, total: _total, status: _status, refunded_date: _day, ...row }, day, amount }) => {
      const entry = { ...row, date: day, amount: Math.abs(amount) };
      return amount < 0 ? paidBack(entry) : earned(entry);
    });

  return [
    ...sales.map(invoice => billedEntry(invoice, invoice.issue_date)),
    ...adjustments
  ];
};

/** A whole invoice as income on one day. */
const billedEntry = (row: InvoiceWithClient, date: string): IncomeEntry => {
  const invoice = asListed(row);
  return {
    date,
    amount: toCents(revenueOf(invoice)),
    received: toNumber(invoice.total_amount) || toNumber(invoice.amount),
    client_name: invoice.client_name,
    invoice_number: invoice.invoice_number
  };
};

/**
 * The invoices that are sales, by the day they were issued — not `created_at`,
 * the moment the row was entered. `issue_date` is `YYYY-MM-DD` text, so it binds
 * directly; running it through `instantRange()` would compare a number with
 * text and return nothing on either engine.
 */
const billedInvoices = async (startDate: string, endDate: string): Promise<InvoiceWithClient[]> =>
  (await databaseService.getMany<InvoiceWithClient>(`
    SELECT i.*, c.name as client_name
    FROM invoices i
    LEFT JOIN clients c ON i.client_id = c.id
    WHERE i.issue_date >= ? AND i.issue_date <= ?
    AND i.deleted_at IS NULL
    ORDER BY i.issue_date DESC
  `, [startDate, endDate])).filter(inv => isBillable(inv.status));

/**
 * Report Management Service
 * Handles report lifecycle management, data processing, and CRUD operations
 */
export class ReportService {
  /**
   * Get all reports ordered by creation date
   */
  async getAllReports(): Promise<DatabaseReport[]> {
    return databaseService.getMany<DatabaseReport>(`
      SELECT id, name, type, date_range_start, date_range_end, data, created_at
      FROM reports
      ORDER BY created_at DESC
    `);
  }

  /**
   * Get report by ID with parsed data field
   */
  async getReportById(id: number): Promise<ParsedReport | null> {
    if (!id || typeof id !== 'number') {
      throw new Error('Valid report ID is required');
    }

    const report = await databaseService.getOne<DatabaseReport>(`
      SELECT id, name, type, date_range_start, date_range_end, data, created_at
      FROM reports
      WHERE id = ?
    `, [id]);

    if (!report) {
      return null;
    }

    // Parse JSON data field if it exists
    const parsedReport: ParsedReport = { ...report };
    if (report.data) {
      try {
        parsedReport.data = JSON.parse(report.data);
      } catch (e) {
        console.warn('Failed to parse report data:', e);
        // Keep original data if parsing fails
      }
    }

    return parsedReport;
  }

  /**
   * Create new report
   */
  async createReport(reportData: ReportData): Promise<{ id: number; changes: number }> {
    if (!reportData || !reportData.name || !reportData.type) {
      throw new Error('Report name and type are required');
    }

    // Get next ID from counter service
    const nextId = await databaseService.getNextSequence('reports');
    const now = utcNow();

    const result = await databaseService.executeQuery(`
      INSERT INTO reports (id, name, type, date_range_start, date_range_end, data, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `, [
      nextId,
      reportData.name,
      reportData.type,
      reportData.date_range_start || '',
      reportData.date_range_end || '',
      reportData.data ? JSON.stringify(reportData.data) : null,
      now
    ]);

    return {
      id: nextId,
      changes: result.changes
    };
  }

  /**
   * Update existing report
   */
  async updateReport(id: number, reportData: ReportData): Promise<{ id: number; changes: number }> {
    if (!id || typeof id !== 'number') {
      throw new Error('Valid report ID is required');
    }

    if (!reportData) {
      throw new Error('Report data is required');
    }

    const result = await databaseService.executeQuery(`
      UPDATE reports
      SET name = ?, type = ?, date_range_start = ?, date_range_end = ?, data = ?
      WHERE id = ?
    `, [
      reportData.name,
      reportData.type,
      reportData.date_range_start || '',
      reportData.date_range_end || '',
      reportData.data ? JSON.stringify(reportData.data) : null,
      id
    ]);

    if (result.changes === 0) {
      throw new Error('Report not found');
    }

    return {
      id: id,
      changes: result.changes
    };
  }

  /**
   * Delete report by ID
   */
  async deleteReport(id: number): Promise<{ id: number; changes: number }> {
    if (!id || typeof id !== 'number') {
      throw new Error('Valid report ID is required');
    }

    const result = await databaseService.executeQuery('DELETE FROM reports WHERE id = ?', [id]);

    if (result.changes === 0) {
      throw new Error('Report not found');
    }

    return {
      id: id,
      changes: result.changes
    };
  }

  /**
   * Check if report exists
   */
  async reportExists(id: number): Promise<boolean> {
    if (!id || typeof id !== 'number') {
      return false;
    }

    return databaseService.exists('reports', 'id', id);
  }

  /**
   * Get reports by type
   */
  async getReportsByType(type: string): Promise<DatabaseReport[]> {
    if (!type || typeof type !== 'string') {
      throw new Error('Valid report type is required');
    }

    return databaseService.getMany<DatabaseReport>(`
      SELECT id, name, type, date_range_start, date_range_end, data, created_at
      FROM reports
      WHERE type = ?
      ORDER BY created_at DESC
    `, [type]);
  }

  /**
   * Get reports within date range
   */
  async getReportsByDateRange(startDate: string, endDate: string): Promise<DatabaseReport[]> {
    if (!startDate || !endDate) {
      throw new Error('Valid date range is required');
    }

    return databaseService.getMany<DatabaseReport>(`
      SELECT id, name, type, date_range_start, date_range_end, data, created_at
      FROM reports
      WHERE created_at >= ? AND created_at <= ?
      ORDER BY created_at DESC
    `, instantRange(startDate, endDate));
  }

  /**
   * Get report count
   */
  async getReportCount(): Promise<number> {
    const result = await databaseService.getOne<{count: number}>(
      'SELECT COUNT(*) as count FROM reports'
    );
    return result?.count || 0;
  }

  /**
   * Get report count by type
   */
  async getReportCountByType(type: string): Promise<number> {
    if (!type || typeof type !== 'string') {
      throw new Error('Valid report type is required');
    }

    const result = await databaseService.getOne<{count: number}>(
      'SELECT COUNT(*) as count FROM reports WHERE type = ?',
      [type]
    );
    return result?.count || 0;
  }

  /**
   * Generate Profit & Loss Report Data
   */
  async generateProfitLossData(
    startDate: string,
    endDate: string,
    fiscalYearStartMonth: number,
    accountingMethod: 'cash' | 'accrual' = 'accrual',
    preset?: string,
    breakdownPeriod: 'monthly' | 'quarterly' = 'quarterly'
  ): Promise<ProfitLossReportData> {
    const invoices = await billedInvoices(startDate, endDate);

    // Get expenses in date range
    const expenses = (await databaseService.getMany<Expense>(`
      SELECT *
      FROM expenses
      WHERE date >= ? AND date <= ?
      AND deleted_at IS NULL
      ORDER BY date DESC
    `, [startDate, endDate])).filter(isProfitCost);

    // Calculate revenue
    const split = await collection();
    const paidRevenue = split.paid(invoices);
    const pendingRevenue = split.pending(invoices);

    const entries: RevenueEntry[] = accountingMethod === 'cash'
      ? await cashEntries(startDate, endDate)
      : await accrualEntries(startDate, endDate);

    const recognizedRevenue = toCents(entries.reduce((sum, entry) => sum + entry.amount, 0));

    // Calculate expenses
    const totalExpenses = expenses.reduce((sum: number, exp) => sum + toNumber(exp.amount), 0);
    const expensesByCategory = expenses.reduce((acc: Record<string, number>, exp) => {
      const category = exp.category || 'Uncategorized';
      acc[category] = (acc[category] || 0) + toNumber(exp.amount);
      return acc;
    }, {});

    const netProfit = recognizedRevenue - totalExpenses;

    // Per-period columns. Bucketed on the same fields and with the same
    // accounting method as the totals above, so the columns reconcile with them.
    const buckets = buildPeriodBuckets(startDate, endDate, breakdownPeriod, fiscalYearStartMonth);

    const periodColumns = buckets.map(bucket => {
      const bucketExpenses = expenses.filter(
        exp => periodKeyFor(exp.date, breakdownPeriod, fiscalYearStartMonth) === bucket.key
      );

      const bucketRevenue = toCents(entries
        .filter(entry => periodKeyFor(entry.date, breakdownPeriod, fiscalYearStartMonth) === bucket.key)
        .reduce((sum, entry) => sum + entry.amount, 0));

      const bucketExpenseTotal = bucketExpenses.reduce(
        (sum: number, exp) => sum + toNumber(exp.amount),
        0
      );

      const bucketExpensesByCategory = bucketExpenses.reduce((acc: Record<string, number>, exp) => {
        const category = exp.category || 'Uncategorized';
        acc[category] = (acc[category] || 0) + toNumber(exp.amount);
        return acc;
      }, {});

      return {
        label: bucket.label,
        revenue: bucketRevenue,
        expenses: bucketExpenseTotal,
        expensesByCategory: bucketExpensesByCategory,
        netIncome: bucketRevenue - bucketExpenseTotal
      };
    });

    return {
      revenue: {
        total: recognizedRevenue,
        paid: paidRevenue,
        pending: pendingRevenue,
        invoices: recognizedRevenue,
        otherIncome: 0
      },
      expenses: {
        total: totalExpenses,
        ...expensesByCategory
      },
      profit: {
        net: netProfit,
        gross: netProfit,
        margin: recognizedRevenue > 0 ? (netProfit / recognizedRevenue) * 100 : 0
      },
      netIncome: netProfit,
      accountingMethod,
      invoices,
      periodColumns,
      // A single column would just restate the Total column beside it.
      hasBreakdown: periodColumns.length > 1,
      breakdownPeriod
    };
  }

  /** Revenue by the day it counts on, on the same rules as the profit and loss report. */
  async generateRevenueData(startDate: string, endDate: string, accountingMethod: 'cash' | 'accrual'): Promise<RevenueEntry[]> {
    const entries = accountingMethod === 'cash'
      ? await cashEntries(startDate, endDate)
      : await accrualEntries(startDate, endDate);
    return entries.map(({ date, amount }) => ({ date, amount }));
  }

  /**
   * A calendar year's income and expenses by Schedule C line, on the same
   * income rules as the profit and loss report.
   */
  async generateTaxYearData(year: number, accountingMethod: 'cash' | 'accrual'): Promise<TaxYearReportData> {
    const [startDate, endDate] = [`${year}-01-01`, `${year}-12-31`];

    const entries = accountingMethod === 'cash'
      ? await cashEntries(startDate, endDate)
      : await accrualEntries(startDate, endDate);

    const [expenses, receipts] = await Promise.all([
      databaseService.getMany<Omit<TaxExpense, 'receipt_files'>>(`
        SELECT * FROM expenses WHERE date >= ? AND date <= ? AND deleted_at IS NULL
      `, [startDate, endDate]),
      databaseService.getMany<{ expense_id: number; filename: string }>(`
        SELECT r.expense_id, r.filename FROM expense_receipts r
        JOIN expenses e ON e.id = r.expense_id
        WHERE e.date >= ? AND e.date <= ? AND e.deleted_at IS NULL
        ORDER BY r.id
      `, [startDate, endDate])
    ]);

    return buildTaxYear(year, accountingMethod, entries, expenses.map(expense => ({
      ...expense,
      receipt_files: receipts.filter(receipt => receipt.expense_id === expense.id).map(receipt => receipt.filename)
    })));
  }

  /**
   * Generate Expense Report Data
   */
  async generateExpenseData(startDate: string, endDate: string): Promise<ExpenseReportData> {
    const expenses = await databaseService.getMany<Expense>(`
      SELECT *
      FROM expenses
      WHERE date >= ? AND date <= ?
      AND deleted_at IS NULL
      ORDER BY date DESC
    `, [startDate, endDate]);

    const costs = expenses.filter(isCost);

    const expensesByCategory = costs.reduce((acc: Record<string, number>, exp) => {
      const category = exp.category || 'Uncategorized';
      acc[category] = (acc[category] || 0) + toNumber(exp.amount);
      return acc;
    }, {});

    const expensesByStatus = expenses.reduce((acc: Record<string, number>, exp) => {
      const status = exp.status || 'pending';
      acc[status] = (acc[status] || 0) + toNumber(exp.amount);
      return acc;
    }, {});

    const totalAmount = costs.reduce((sum: number, exp) => sum + toNumber(exp.amount), 0);

    return {
      expenses,
      expensesByCategory,
      expensesByStatus,
      totalAmount,
      totalCount: expenses.length
    };
  }

  /**
   * Generate Invoice Report Data
   */
  async generateInvoiceData(startDate: string, endDate: string): Promise<InvoiceReportData> {
    // Windowed on issue_date, not created_at — see generateProfitLossData
    // above for why the bind changes with the field.
    const invoices = await databaseService.getMany<InvoiceWithClient>(`
      SELECT i.*, c.name as client_name
      FROM invoices i
      LEFT JOIN clients c ON i.client_id = c.id
      WHERE i.issue_date >= ? AND i.issue_date <= ?
      AND i.deleted_at IS NULL
      ORDER BY i.issue_date DESC
    `, [startDate, endDate]);

    const invoicesByStatus = invoices.reduce((acc: Record<string, number>, inv) => {
      const status = inv.status || 'draft';
      acc[status] = (acc[status] || 0) + revenueOf(inv);
      return acc;
    }, {});

    const billed = invoices.filter(inv => isBillable(inv.status));

    const invoicesByClient = billed.reduce((acc: Record<string, number>, inv) => {
      const clientName = inv.client_name || 'Unknown Client';
      acc[clientName] = (acc[clientName] || 0) + revenueOf(inv);
      return acc;
    }, {});

    const totalAmount = billed.reduce((sum: number, inv) => sum + revenueOf(inv), 0);
    const split = await collection();
    const paidAmount = split.paid(billed);
    const pendingAmount = split.pending(billed);
    const overdueAmount = split.overdue(billed);

    return {
      invoices,
      invoicesByStatus,
      invoicesByClient,
      totalAmount,
      paidAmount,
      pendingAmount,
      overdueAmount,
      totalCount: invoices.length
    };
  }

  /**
   * Generate Client Report Data
   */
  async generateClientData(startDate?: string, endDate?: string): Promise<ClientReportData> {
    const clients = await databaseService.getMany<Client>(`
      SELECT *
      FROM clients
      WHERE deleted_at IS NULL
      ORDER BY name ASC
    `);

    let invoiceFilter: string;
    // Calendar days, bound directly — `issue_date` is `YYYY-MM-DD` text, so it
    // must not go through `instantRange()`. Same reasoning as the profit-and-loss
    // and invoice queries above.
    const params: string[] = [];

    if (startDate && endDate) {
      invoiceFilter = 'WHERE i.issue_date >= ? AND i.issue_date <= ? AND i.deleted_at IS NULL';
      params.push(startDate, endDate);
    } else {
      invoiceFilter = 'WHERE i.deleted_at IS NULL';
    }

    const invoices = await databaseService.getMany<InvoiceWithClient>(`
      SELECT i.*, c.name as client_name
      FROM invoices i
      LEFT JOIN clients c ON i.client_id = c.id
      ${invoiceFilter}
      ORDER BY i.issue_date DESC
    `, params);

    const split = await collection();
    const clientStats: ClientReportEntry[] = clients.map((client): ClientReportEntry => {
      const clientInvoices = invoices.filter(
        (inv) => inv.client_id === client.id && isBillable(inv.status)
      );
      const totalRevenue = clientInvoices.reduce((sum: number, inv) => sum + revenueOf(inv), 0);
      const paidRevenue = split.paid(clientInvoices);
      const pendingRevenue = split.pending(clientInvoices);
      const overdueRevenue = split.overdue(clientInvoices);

      return {
        ...client,
        totalInvoices: clientInvoices.length,
        totalRevenue,
        paidRevenue,
        pendingRevenue,
        overdueRevenue
      };
    }).filter((client) => client.totalInvoices > 0);

    const totalRevenue = clientStats.reduce((sum: number, client) => sum + client.totalRevenue, 0);
    const totalPaidRevenue = clientStats.reduce((sum: number, client) => sum + client.paidRevenue, 0);
    const totalPendingRevenue = clientStats.reduce((sum: number, client) => sum + client.pendingRevenue, 0);
    const totalOverdueRevenue = clientStats.reduce((sum: number, client) => sum + client.overdueRevenue, 0);

    return {
      clients: clientStats,
      totalClients: clientStats.length,
      totalRevenue,
      totalPaidRevenue,
      totalPendingRevenue,
      totalOverdueRevenue
    };
  }
}

// Export singleton instance
export const reportService = new ReportService();