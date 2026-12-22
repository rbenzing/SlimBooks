import type { InvoiceStatus } from '../types/index.js';

/** Statuses that make an invoice a sale. A draft or a cancellation is not one. */
export const BILLABLE_STATUSES: readonly InvoiceStatus[] = ['sent', 'paid', 'overdue'];

export const isBillable = (status: InvoiceStatus | undefined): boolean =>
  status !== undefined && BILLABLE_STATUSES.includes(status);

/**
 * What an invoice earns: everything it charges except sales tax, which is owed to
 * the state. Older rows carry no total, only an amount.
 */
export const revenueOf = (invoice: { amount: unknown; tax_amount?: unknown; total_amount?: unknown }): number => {
  const total = Number(invoice.total_amount) || 0;
  return total > 0 ? total - (Number(invoice.tax_amount) || 0) : Number(invoice.amount) || 0;
};

/** Half a cent: sums of REAL columns drift by less than that. */
export const MONEY_TOLERANCE = 0.005;
