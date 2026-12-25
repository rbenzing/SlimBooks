import type { InvoiceStatus } from '../types/index.js';
import { toCents } from './taxYear.util.js';

export const INVOICE_STATUSES: readonly InvoiceStatus[] = ['draft', 'sent', 'paid', 'overdue', 'cancelled'];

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

/** A cent of slack: a caller may round each part before adding them up. */
const ADDING_SLACK = 0.01 + MONEY_TOLERANCE;

export interface InvoiceFigures {
  amount: number;
  tax_amount: number;
  shipping_amount: number;
  total_amount: number;
}

const money = (value: unknown, name: string): number => {
  const number = Number(value ?? 0);
  if (!Number.isFinite(number) || number < 0) {
    throw new Error(`Valid invoice ${name} is required; it cannot be negative`);
  }
  return number;
};

/** The sum of the line totals, or null where the lines do not state them. */
const linesTotal = (lineItems: unknown): number | null => {
  if (typeof lineItems !== 'string' || !lineItems) return null;
  let lines: unknown;
  try {
    lines = JSON.parse(lineItems);
  } catch {
    throw new Error('The line items could not be read');
  }
  if (!Array.isArray(lines) || lines.length === 0) return null;
  const totals = lines.map(line => (line as { total?: unknown } | null)?.total);
  return totals.every((total): total is number => typeof total === 'number')
    ? totals.reduce((sum, total) => sum + total, 0)
    : null;
};

/**
 * The figures to store for an invoice: to the cent, and adding up.
 *
 * A total that was not sent is worked out; one that disagrees with its parts is
 * refused rather than corrected, since either could be the wrong one.
 */
export const invoiceFigures = (given: {
  amount?: unknown;
  tax_amount?: unknown;
  shipping_amount?: unknown;
  total_amount?: unknown;
  line_items?: unknown;
}): InvoiceFigures => {
  const amount = money(given.amount, 'amount');
  const tax = money(given.tax_amount, 'tax amount');
  const shipping = money(given.shipping_amount, 'shipping amount');
  const total = money(given.total_amount, 'total');

  if (total && Math.abs(total - (amount + tax + shipping)) > ADDING_SLACK) {
    throw new Error('The invoice total does not equal the subtotal plus tax and shipping');
  }
  const lines = linesTotal(given.line_items);
  if (lines !== null && Math.abs(lines - amount) > ADDING_SLACK) {
    throw new Error('The line items do not add up to the invoice subtotal');
  }

  const parts = { amount: toCents(amount), tax_amount: toCents(tax), shipping_amount: toCents(shipping) };
  return { ...parts, total_amount: toCents(parts.amount + parts.tax_amount + parts.shipping_amount) };
};
