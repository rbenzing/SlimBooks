// Migration 020: bring invoice status in step with the payments already recorded
//
// Recording a payment used not to touch its invoice, so a fully paid invoice can
// still read 'sent'. Payments are never removed here: an overpaid invoice may be
// a double entry or a real overpayment, and only the owner knows which.

import type { IDatabase } from '../../types/database.types.js';
import { MONEY_TOLERANCE } from '../../utils/invoiceRules.util.js';

interface ReceivedInvoice {
  id: number;
  invoice_number: string;
  status: string;
  amount: number;
  total_amount: number | null;
  stripe_payment_link_id: string | null;
  received: number;
  last_day: string;
}

export const up = async (db: IDatabase): Promise<void> => {
  console.log('Running migration 020: Settle invoices from recorded payments');

  if (!(await db.tableExists('invoices')) || !(await db.tableExists('payments'))) return;

  const invoices = await db.getMany<ReceivedInvoice>(`
    SELECT i.id, i.invoice_number, i.status, i.amount, i.total_amount, i.stripe_payment_link_id,
           SUM(p.amount) as received, MAX(p.date) as last_day
    FROM invoices i
    JOIN payments p ON p.invoice_id = i.id AND p.status = 'received' AND p.deleted_at IS NULL
    WHERE i.deleted_at IS NULL AND i.status != 'cancelled'
    GROUP BY i.id, i.invoice_number, i.status, i.amount, i.total_amount, i.stripe_payment_link_id
  `);
  const now = db.dialect.now();

  for (const invoice of invoices) {
    const total = Number(invoice.total_amount || invoice.amount);
    const received = Number(invoice.received);

    if (invoice.status !== 'paid' && total > 0 && received >= total - MONEY_TOLERANCE) {
      await db.executeQuery(
        `UPDATE invoices SET status = 'paid', paid_date = ?, updated_at = ${now} WHERE id = ?`,
        [invoice.last_day, invoice.id]
      );
      console.log(`Invoice ${invoice.invoice_number} is fully paid and is now marked paid`);
    }

    if (received > total + MONEY_TOLERANCE) {
      console.warn(
        `Check invoice ${invoice.invoice_number}: ${received.toFixed(2)} is recorded against a total of ` +
          `${total.toFixed(2)}. A payment may have been entered twice.`
      );
    }

    // The link was made for the full total, before this money arrived.
    if (invoice.stripe_payment_link_id) {
      await db.executeQuery(
        `UPDATE invoices SET stripe_payment_link_id = NULL, stripe_payment_link_url = NULL, updated_at = ${now} WHERE id = ?`,
        [invoice.id]
      );
      console.warn(
        `Deactivate Stripe payment link ${invoice.stripe_payment_link_id} in the Stripe dashboard: it charges ` +
          `the full total of invoice ${invoice.invoice_number}, which already has money against it.`
      );
    }
  }
};
