// Keeps an invoice's status in step with the money received against it.

import { databaseService } from '../core/DatabaseService.js';
import type { InvoiceStatus } from '../types/index.js';
import { MONEY_TOLERANCE } from '../utils/invoiceRules.util.js';
import { utcCalendarDay } from '../utils/utcTime.util.js';

export const amountReceived = async (invoiceId: number): Promise<number> => {
  const row = await databaseService.getOne<{ total: number | null }>(
    `SELECT SUM(amount) as total FROM payments
     WHERE invoice_id = ? AND status = 'received' AND deleted_at IS NULL`,
    [invoiceId]
  );
  return Number(row?.total ?? 0);
};

export const balanceOwed = async (invoice: { id: number; amount: number; total_amount?: number }): Promise<number> =>
  Number(invoice.total_amount || invoice.amount) - await amountReceived(invoice.id);

/** Hold the invoice's row until the transaction ends. */
export const lockInvoice = async (invoiceId: number): Promise<void> => {
  await databaseService.executeQuery('UPDATE invoices SET updated_at = updated_at WHERE id = ?', [invoiceId]);
};

/**
 * Refuse money an invoice cannot take. Call it first inside the transaction
 * that records it: the write holds the row, so two receipts cannot both fit.
 */
export const assertPayable = async (invoiceId: number, amount: number, excludingPaymentId = 0): Promise<void> => {
  await lockInvoice(invoiceId);
  const invoice = await databaseService.getOne<{ status: InvoiceStatus; amount: number; total_amount: number }>(
    'SELECT status, amount, total_amount FROM invoices WHERE id = ?', [invoiceId]
  );
  if (!invoice) return;
  if (invoice.status === 'cancelled') {
    throw new Error('This invoice is cancelled, so it cannot take a payment');
  }

  const total = Number(invoice.total_amount || invoice.amount);
  if (total <= 0) return;
  const others = await databaseService.getOne<{ total: number | null }>(
    `SELECT SUM(amount) as total FROM payments
     WHERE invoice_id = ? AND id != ? AND status = 'received' AND deleted_at IS NULL`,
    [invoiceId, excludingPaymentId]
  );
  const received = Number(others?.total ?? 0);

  // Paid with nothing on record: this receipt becomes all of the invoice's
  // income, so a part of the total would lose the rest.
  if (invoice.status === 'paid' && received === 0 && Math.abs(amount - total) > MONEY_TOLERANCE) {
    throw new Error(`This invoice is already marked paid; record the whole ${total.toFixed(2)} or nothing`);
  }
  if (amount > total - received + MONEY_TOLERANCE) {
    throw new Error(
      `Only ${Math.max(total - received, 0).toFixed(2)} is owed on this invoice; record any extra as a separate payment`
    );
  }
};

/**
 * Make sent and overdue agree with the due date. An invoice is overdue from the
 * day after it is due. Returns how many changed.
 */
export const markOverdueInvoices = async (): Promise<number> => {
  const today = utcCalendarDay(new Date());
  const now = databaseService.dialect.now();

  const late = await databaseService.executeQuery(
    `UPDATE invoices SET status = 'overdue', updated_at = ${now}
     WHERE status = 'sent' AND due_date != '' AND due_date < ?`,
    [today]
  );
  const extended = await databaseService.executeQuery(
    `UPDATE invoices SET status = 'sent', updated_at = ${now}
     WHERE status = 'overdue' AND due_date >= ?`,
    [today]
  );
  return late.changes + extended.changes;
};

/**
 * Recompute one invoice after received money against it changed.
 *
 * Call it inside the transaction that changed the payment.
 */
export const settleInvoice = async (invoiceId: number): Promise<void> => {
  const invoice = await databaseService.getOne<{
    status: InvoiceStatus;
    amount: number;
    total_amount: number;
    due_date: string | null;
  }>('SELECT status, amount, total_amount, due_date FROM invoices WHERE id = ?', [invoiceId]);

  if (!invoice || invoice.status === 'cancelled') return;

  const total = Number(invoice.total_amount || invoice.amount);
  const covered = total > 0 && await amountReceived(invoiceId) >= total - MONEY_TOLERANCE;
  const now = databaseService.dialect.now();

  if (covered) {
    // A later receipt must not move the day an invoice was settled.
    if (invoice.status === 'paid') return;
    const latest = await databaseService.getOne<{ day: string }>(
      `SELECT MAX(date) as day FROM payments
       WHERE invoice_id = ? AND status = 'received' AND deleted_at IS NULL`,
      [invoiceId]
    );
    await databaseService.executeQuery(
      `UPDATE invoices SET status = 'paid', paid_date = ?, updated_at = ${now} WHERE id = ?`,
      [latest?.day ?? null, invoiceId]
    );
    return;
  }

  if (invoice.status === 'paid') {
    const overdue = !!invoice.due_date && invoice.due_date < utcCalendarDay(new Date());
    await databaseService.executeQuery(
      `UPDATE invoices SET status = ?, paid_date = NULL, updated_at = ${now} WHERE id = ?`,
      [overdue ? 'overdue' : 'sent', invoiceId]
    );
  }
};
