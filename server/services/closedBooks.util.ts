// "Books closed through": once a year is filed, nothing may change a figure dated
// on or before that day.
//
// Judged by figures, not by rows. A note on a filed expense, or refunding old
// money today, leaves the filed totals alone and is allowed.

import { databaseService } from '../core/DatabaseService.js';
import { ValidationError } from '../middleware/errorHandler.js';
import type { InvoiceStatus } from '../types/index.js';
import { isBillable, MONEY_TOLERANCE, revenueOf } from '../utils/invoiceRules.util.js';
import { settingsService } from './SettingsService.js';

/** An amount a report counts on a day. `key` separates amounts that may not stand in for each other. */
export interface Figure {
  day: string;
  key: string;
  amount: number;
}

export const paymentFigures = (payment: {
  date: string;
  amount: number;
  status?: string | null | undefined;
  invoice_id?: number | null | undefined;
  refunded_date?: string | null | undefined;
  not_income?: boolean | number | null | undefined;
}): Figure[] => {
  if (payment.not_income) return [];
  const key = `cash|${payment.invoice_id || ''}`;
  const amount = Number(payment.amount);
  const status = payment.status || 'received';

  if (status === 'received') return [{ day: payment.date, key, amount }];
  if (status === 'refunded' && payment.refunded_date) {
    return [
      { day: payment.date, key, amount },
      { day: payment.refunded_date, key, amount: -amount },
      // Accrual reports see only the refund, so a receipt on the same day must
      // not cancel it out.
      ...(payment.invoice_id
        ? [{ day: payment.refunded_date, key: `refund|${payment.invoice_id}`, amount }]
        : [])
    ];
  }
  return [];
};

export const expenseFigures = (expense: {
  date: string;
  amount: number;
  status?: string | null | undefined;
  category?: string | null | undefined;
}): Figure[] => expense.status === 'rejected'
  ? []
  : [{ day: expense.date, key: `cost|${expense.category ?? ''}`, amount: Number(expense.amount) }];

export const saleFigures = (invoice: {
  id?: number;
  status?: InvoiceStatus | undefined;
  issue_date?: string | null | undefined;
  amount?: unknown;
  tax_amount?: unknown;
  total_amount?: unknown;
}): Figure[] => {
  if (!isBillable(invoice.status) || !invoice.issue_date) return [];
  const day = invoice.issue_date;
  return [
    { day, key: `sale|${invoice.id ?? ''}`, amount: revenueOf({ amount: invoice.amount, tax_amount: invoice.tax_amount, total_amount: invoice.total_amount }) },
    { day, key: `tax|${invoice.id ?? ''}`, amount: Number(invoice.tax_amount) || 0 }
  ];
};

/**
 * No money on record against the invoice. A pending or failed payment is not
 * money, so it leaves the invoice's own income standing.
 */
export const noMoneyRecorded = (invoices: string): string =>
  `NOT EXISTS (SELECT 1 FROM payments p WHERE p.invoice_id = ${invoices}.id AND p.deleted_at IS NULL
   AND p.status IN ('received', 'refunded'))`;

/**
 * The income a paid invoice shows with no payment behind it, as older books can.
 * Recording any payment replaces it, so it is what stands to be lost.
 */
export const unrecordedFigures = async (invoiceId: number | null | undefined): Promise<Figure[]> => {
  if (!invoiceId) return [];
  const invoice = await databaseService.getOne<{ amount: number; total_amount: number; day: string | null }>(
    `SELECT amount, total_amount, COALESCE(paid_date, issue_date) as day FROM invoices
     WHERE id = ? AND status = 'paid'
     AND ${noMoneyRecorded('invoices')}`,
    [invoiceId]
  );
  return invoice?.day
    ? [{ day: invoice.day, key: `cash|${invoiceId}`, amount: Number(invoice.total_amount || invoice.amount) }]
    : [];
};

export const closedThrough = async (): Promise<string> => {
  const company = await settingsService.getSettingByKey('company.company_settings') as
    { booksClosedThrough?: string } | null;
  return company?.booksClosedThrough ?? '';
};

/** Refuse a change that would leave the closed period adding up differently. */
export const assertOpen = async (before: Figure[], after: Figure[]): Promise<void> => {
  const closed = await closedThrough();
  if (!closed) return;

  const difference = new Map<string, number>();
  const add = (figures: Figure[], sign: 1 | -1): void => {
    for (const { day, key, amount } of figures) {
      if (day > closed) continue;
      const at = `${day}|${key}`;
      difference.set(at, (difference.get(at) ?? 0) + sign * amount);
    }
  };
  add(after, 1);
  add(before, -1);

  if ([...difference.values()].some(amount => Math.abs(amount) > MONEY_TOLERANCE)) {
    throw new ValidationError(
      `The books are closed through ${closed}, and this would change a figure dated on or before that day`
    );
  }
};
