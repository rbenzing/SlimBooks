import type { InvoiceStatus } from '../types/index.js';

/** Statuses that make an invoice a sale. A draft or a cancellation is not one. */
export const BILLABLE_STATUSES: readonly InvoiceStatus[] = ['sent', 'paid', 'overdue'];

export const isBillable = (status: InvoiceStatus | undefined): boolean =>
  status !== undefined && BILLABLE_STATUSES.includes(status);

/** Half a cent: sums of REAL columns drift by less than that. */
export const MONEY_TOLERANCE = 0.005;
