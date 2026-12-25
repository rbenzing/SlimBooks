// Recurring Invoice Processor Service
// Handles creating invoices from recurring templates and updating next due dates

import { databaseService } from '../core/DatabaseService.js';
import { auditService } from './AuditService.js';
import { recurringInvoiceTemplateService } from './RecurringInvoiceTemplateService.js';
import { invoiceNumberService } from './InvoiceNumberService.js';
import { companyToday } from '../utils/companyDay.util.js';
import { utcCalendarDay } from '../utils/utcTime.util.js';
import { toCents } from '../utils/taxYear.util.js';

/**
 * Invoice creation data interface
 */
interface InvoiceCreationData {
  id: number;
  invoice_number: string;
  client_id: number;
  recurring_template_id: number;
  /** Which billing period this invoice covers. Unique per template. */
  recurring_period_date: string;
  amount: number;
  tax_amount: number;
  total_amount: number;
  status: string;
  due_date: string;
  issue_date: string;
  description: string | null;
  line_items: string | null;
  notes: string | null;
  payment_terms: string;
  shipping_amount: number;
  tax_rate_id: string | null;
  shipping_rate_id: string | null;
}

/**
 * Recurring Invoice Processor Service
 * Handles the creation of invoices from recurring templates
 */
export class RecurringInvoiceProcessorService {
  /**
   * Process all due recurring templates and create invoices
   */
  async processAllDueTemplates(): Promise<{ created: number; skipped: number; errors: string[] }> {
    const results = {
      created: 0,
      skipped: 0,
      errors: [] as string[]
    };

    try {
      const dueTemplates = await recurringInvoiceTemplateService.getTemplatesDueForProcessing();

      for (const template of dueTemplates) {
        try {
          if (await this.billPeriod(template) === null) results.skipped++;
          else results.created++;
        } catch (error) {
          const message = (error as Error).message;

          // The unique index is the real guarantee. A duplicate period here
          // means another instance billed it first — success, not failure.
          // (MySQL names the index, SQLite the columns.)
          if (message.includes('idx_invoices_recurring_period') || message.includes('invoices.recurring_period_date')) {
            results.skipped++;
            continue;
          }

          results.errors.push(`Template ID ${template.id}: ${message}`);
          // Nobody is watching this run, and its callers report only a count.
          console.error(`Recurring invoices: Template ID ${template.id}: ${message}`);
        }
      }
    } catch (error) {
      results.errors.push(`Failed to fetch due templates: ${(error as Error).message}`);
      console.error(`Recurring invoices: failed to fetch due templates: ${(error as Error).message}`);
    }

    return results;
  }

  /**
   * Process a specific recurring template
   */
  async processSingleTemplate(templateId: number): Promise<{ success: boolean; invoiceId?: number; error?: string }> {
    try {
      const template = await recurringInvoiceTemplateService.getRecurringTemplateById(templateId);
      
      if (!template) {
        return { success: false, error: 'Recurring template not found' };
      }

      if (!template.is_active) {
        return { success: false, error: 'Recurring template is inactive' };
      }

      const client = await databaseService.getOne(
        'SELECT id FROM clients WHERE id = ? AND deleted_at IS NULL',
        [template.client_id]
      );
      if (!client) {
        return { success: false, error: 'The client for this template has been deleted' };
      }

      const invoiceId = await this.billPeriod(template);
      if (invoiceId === null) {
        return { success: false, error: 'An invoice already exists for this billing period' };
      }

      return { success: true, invoiceId };

    } catch (error) {
      return { success: false, error: (error as Error).message };
    }
  }

  /**
   * Bill the template's current period and advance it.
   *
   * One transaction: creating the invoice and advancing the template as two
   * statements meant a process killed between them — which an ephemeral host
   * does on every redeploy — re-billed the period on the next boot. The number
   * and id are taken inside it too, so nothing is burned when it rolls back.
   *
   * @returns the new invoice id, or null if the period was already billed.
   */
  private async billPeriod(
    template: Parameters<RecurringInvoiceProcessorService['buildInvoiceRow']>[0] & {
      frequency: string;
      next_invoice_date: string;
    }
  ): Promise<number | null> {
    const periodDate = template.next_invoice_date;

    const raised = await databaseService.withTransaction(async () => {
      const billed = await databaseService.getOne<{ id: number }>(
        'SELECT id FROM invoices WHERE recurring_template_id = ? AND recurring_period_date = ?',
        [template.id, periodDate]
      );

      const invoiceId = billed
        ? null
        : await this.insertInvoiceRow(await this.buildInvoiceRow(template, periodDate));

      // A custom frequency has no interval, so its date stays where the user put it.
      const nextDate = recurringInvoiceTemplateService.calculateNextInvoiceDate(
        periodDate,
        template.frequency,
        await this.anchorDay(template.id, periodDate)
      );

      if (nextDate !== periodDate) {
        await databaseService.executeQuery(
          `UPDATE recurring_invoice_templates SET next_invoice_date = ?, updated_at = ${databaseService.dialect.now()} WHERE id = ?`,
          [nextDate, template.id]
        );
      }

      return invoiceId;
    });

    // After the commit, so a change that was rolled back leaves no record.
    if (raised !== null) {
      await auditService.record({
        action: 'invoice.create',
        outcome: 'success',
        targetType: 'invoice',
        targetId: raised,
        details: { source: 'recurring', template: template.id }
      });
    }

    return raised;
  }

  /**
   * The day of the month the schedule is meant to fall on.
   *
   * Only a month-end date can have been clamped (31 January -> 28 February), and
   * then the periods already billed remember the longer day.
   */
  private async anchorDay(templateId: number, periodDate: string): Promise<number> {
    const day = Number(periodDate.slice(8, 10));
    const dayAfter = new Date(periodDate);
    dayAfter.setUTCDate(dayAfter.getUTCDate() + 1);
    if (dayAfter.getUTCDate() !== 1) return day;

    const billed = await databaseService.getMany<{ recurring_period_date: string }>(
      'SELECT recurring_period_date FROM invoices WHERE recurring_template_id = ?',
      [templateId]
    );

    return Math.max(day, ...billed.map(row => Number(row.recurring_period_date.slice(8, 10))));
  }

  /** Assemble the invoice row for a template's billing period. */
  private async buildInvoiceRow(
    template: {
      id: number;
      client_id: number;
      amount: number;
      description?: string | null;
      payment_terms: string;
      line_items?: string | null;
      tax_amount: number;
      tax_rate_id?: string | null;
      shipping_amount: number;
      shipping_rate_id?: string | null;
      notes?: string | null;
    },
    periodDate: string
  ): Promise<InvoiceCreationData> {
    // The same numbering service manual invoices use, so a configured prefix
    // applies to both and the counter is not advanced twice.
    const invoiceNumber = await invoiceNumberService.generateInvoiceNumber();

    // Dated by the period it bills, so a catch-up run does not move old sales to today.
    const issueDate: string = periodDate;
    const dueDate = this.calculateDueDate(issueDate, template.payment_terms);

    // `recurring_invoice_templates.amount` is the GROSS total — tax and shipping
    // already included. That is what the template editor has always written to
    // it (`amount: total`), and the table has no separate total column to hold
    // it instead. `invoices.amount` means the opposite: the subtotal, with
    // `total_amount` alongside it.
    //
    // This line used to read `template.amount + tax + shipping`, adding both a
    // second time. A template the user built as 1,100 generated an invoice for
    // 1,200, silently, every cycle, from 2.2.0 until now. The two spellings of
    // "amount" are the whole bug, so the conversion between them belongs here,
    // named, rather than being assumed at either end.
    const taxAmount = toCents(template.tax_amount ?? 0);
    const shippingAmount = toCents(template.shipping_amount ?? 0);
    const total = toCents(template.amount);
    const subtotal = toCents(total - taxAmount - shippingAmount);

    return {
      id: await databaseService.getNextSequence('invoices'),
      invoice_number: invoiceNumber,
      client_id: template.client_id,
      recurring_template_id: template.id,
      recurring_period_date: periodDate,
      amount: subtotal,
      tax_amount: taxAmount,
      total_amount: total,
      status: 'draft',
      due_date: dueDate,
      issue_date: issueDate,
      description: template.description ?? null,
      line_items: template.line_items ?? null,
      notes: template.notes ?? null,
      payment_terms: template.payment_terms,
      shipping_amount: shippingAmount,
      tax_rate_id: template.tax_rate_id ?? null,
      shipping_rate_id: template.shipping_rate_id ?? null
    };
  }

  /** Insert an assembled invoice row. */
  private async insertInvoiceRow(data: InvoiceCreationData): Promise<number> {
    await databaseService.executeQuery(
      `INSERT INTO invoices (
        id, invoice_number, client_id, recurring_template_id, recurring_period_date,
        amount, tax_amount, total_amount, status, due_date, issue_date,
        description, line_items, notes, payment_terms, shipping_amount,
        tax_rate_id, shipping_rate_id, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${databaseService.dialect.now()}, ${databaseService.dialect.now()})`,
      [
        data.id,
        data.invoice_number,
        data.client_id,
        data.recurring_template_id,
        data.recurring_period_date,
        data.amount,
        data.tax_amount,
        data.total_amount,
        data.status,
        data.due_date,
        data.issue_date,
        data.description,
        data.line_items,
        data.notes,
        data.payment_terms,
        data.shipping_amount,
        data.tax_rate_id,
        data.shipping_rate_id
      ]
    );

    return data.id;
  }


  /**
   * Calculate due date based on payment terms
   */
  private calculateDueDate(issueDate: string, paymentTerms: string): string {
    // `new Date('2026-03-01')` parses as UTC midnight, so the day arithmetic
    // must be UTC too. Adding days in local time shifts the instant by an hour
    // across a daylight-saving change, landing on the previous day.
    const date = new Date(issueDate);

    // Parse payment terms (e.g., "Net 30", "Due on receipt", "30 days")
    const terms = paymentTerms.toLowerCase();

    if (terms.includes('receipt') || terms.includes('due immediately')) {
      // Due immediately
      return issueDate;
    }

    // Extract number of days from payment terms
    const daysMatch = terms.match(/(\d+)\s*(day|days)/);
    // The template editor stores `net_15`; imports and hand entry use "Net 15".
    const netMatch = terms.match(/net[\s_-]*(\d+)/);

    let daysToAdd = 30; // Default to 30 days

    if (netMatch && netMatch[1]) {
      daysToAdd = parseInt(netMatch[1]);
    } else if (daysMatch && daysMatch[1]) {
      daysToAdd = parseInt(daysMatch[1]);
    }

    date.setUTCDate(date.getUTCDate() + daysToAdd);
    return utcCalendarDay(date);
  }

  /**
   * Get processing statistics
   */
  async getProcessingStats(): Promise<{
    totalActiveTemplates: number;
    templatesDueToday: number;
    templatesOverdue: number;
    nextProcessingDate?: string | undefined;
  }> {
    const today = await companyToday();

    const activeTemplates = await databaseService.getOne<{ count: number }>(
      'SELECT COUNT(*) as count FROM recurring_invoice_templates WHERE is_active = 1'
    );

    const dueToday = await databaseService.getOne<{ count: number }>(
      'SELECT COUNT(*) as count FROM recurring_invoice_templates WHERE is_active = 1 AND next_invoice_date = ?',
      [today]
    );

    const overdue = await databaseService.getOne<{ count: number }>(
      'SELECT COUNT(*) as count FROM recurring_invoice_templates WHERE is_active = 1 AND next_invoice_date < ?',
      [today]
    );

    const nextProcessing = await databaseService.getOne<{ next_date: string }>(
      'SELECT next_invoice_date as next_date FROM recurring_invoice_templates WHERE is_active = 1 AND next_invoice_date > ? ORDER BY next_invoice_date ASC LIMIT 1',
      [today]
    );

    return {
      totalActiveTemplates: activeTemplates?.count || 0,
      templatesDueToday: dueToday?.count || 0,
      templatesOverdue: overdue?.count || 0,
      nextProcessingDate: nextProcessing?.next_date
    };
  }
}

// Export singleton instance
export const recurringInvoiceProcessorService = new RecurringInvoiceProcessorService();