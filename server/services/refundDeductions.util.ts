// What refunds do to sales already counted on the accrual basis.
//
// Money handed back reduces a sale only when it leaves the invoice short of its
// total. Handing back an overpayment does not, and money that arrives again puts
// the sale back.

import { MONEY_TOLERANCE } from '../utils/invoiceRules.util.js';
import { toCents } from '../utils/taxYear.util.js';

export interface SettledPayment {
  invoice_id: number;
  /** What the invoice charges. */
  total: number;
  amount: number;
  date: string;
  status: string;
  refunded_date: string | null;
}

/** `amount` is money on `day`: negative comes off sales, positive goes back on. */
export interface SaleAdjustment<T> {
  payment: T;
  day: string;
  amount: number;
}

/**
 * Walked in date order, so what happens later never changes an earlier day.
 */
export const saleAdjustments = <T extends SettledPayment>(payments: T[]): SaleAdjustment<T>[] => {
  const events = payments.flatMap(payment => {
    const received = { payment, day: payment.date, returned: false };
    if (payment.status === 'received') return [received];
    return payment.status === 'refunded' && payment.refunded_date
      ? [received, { payment, day: payment.refunded_date, returned: true }]
      : [];
  });
  // Money arrives before it goes back on the same day.
  events.sort((a, b) => a.day.localeCompare(b.day) || Number(a.returned) - Number(b.returned));

  const invoices = new Map<number, { held: number; deducted: number }>();
  const adjustments: SaleAdjustment<T>[] = [];

  for (const { payment, day, returned } of events) {
    const state = invoices.get(payment.invoice_id) ?? { held: 0, deducted: 0 };
    invoices.set(payment.invoice_id, state);
    const amount = Number(payment.amount);
    let change: number;

    if (returned) {
      const spare = Math.max(state.held - Number(payment.total), 0);
      change = -Math.min(Math.max(amount - spare, 0), Number(payment.total) - state.deducted);
      state.held -= amount;
    } else {
      change = Math.min(amount, state.deducted);
      state.held += amount;
    }
    state.deducted -= change;

    if (Math.abs(change) > MONEY_TOLERANCE) {
      adjustments.push({ payment, day, amount: toCents(change) });
    }
  }

  return adjustments;
};
