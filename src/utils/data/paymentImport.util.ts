// How payments move to and from CSV.

import { toCalendarDay } from './period.util';
import { asText, isYes } from './import-export.util';
import { parseDisplayDate } from '@/utils/formatting';
import { PAYMENT_METHODS, type FieldMapping, type Payment, type PaymentMethod, type PaymentStatus } from '@/types';

export type PaymentCsvRow = Record<string, string | number | boolean>;

/**
 * Statuses other software writes, matched whole. Matching part of a word turns
 * "unpaid" into "paid".
 */
const STATUS_WORDS: Record<string, PaymentStatus> = {
  received: 'received', paid: 'received', complete: 'received', completed: 'received',
  successful: 'received', succeeded: 'received', settled: 'received', cleared: 'received',
  pending: 'pending', processing: 'pending',
  failed: 'failed', error: 'failed', declined: 'failed',
  refunded: 'refunded', refund: 'refunded'
};

const toMethod = (value: string): string => {
  const method = value.toLowerCase().replace(/\s+/g, '_');
  if (method === 'stripe' || PAYMENT_METHODS.includes(method as PaymentMethod)) return method;
  if (method.includes('card') || method.includes('credit')) return 'credit_card';
  if (method.includes('bank') || method.includes('transfer')) return 'bank_transfer';
  if (method.includes('paypal')) return 'paypal';
  if (method.includes('check') || method.includes('cheque')) return 'check';
  if (method.includes('cash')) return 'cash';
  return 'other';
};

/** `-50`, `-$50` and the accountant's `(50.00)` are all negative. */
const toAmount = (value: string): number => {
  const text = value.replace(/[$,\s]/g, '');
  const bracketed = /^\((.*)\)$/.exec(text);
  return (bracketed ? -parseFloat(bracketed[1]!) : parseFloat(text)) || 0;
};

/** An unreadable date is left as typed, for the server to refuse. */
const toDay = (value: string): string => {
  const parsed = parseDisplayDate(value);
  return isNaN(parsed.getTime()) ? value : toCalendarDay(parsed);
};

/** One CSV row under the caller's column choices, and why it cannot be imported. */
export const mapPaymentRow = (
  csvRow: Record<string, unknown>,
  mappings: FieldMapping[]
): { row: PaymentCsvRow; errors: string[] } => {
  const source: Record<string, string> = {};
  for (const { csvField, dbField } of mappings) {
    if (csvField) source[dbField] = String(csvRow[csvField] ?? '').trim();
  }

  const row: PaymentCsvRow = { ...source };
  const errors: string[] = [];
  const status = STATUS_WORDS[(source.status ?? '').toLowerCase()] ?? 'pending';
  row.status = status;
  row.method = toMethod(source.method || 'other');
  if (source.date) row.date = toDay(source.date);

  if (source.amount !== undefined) {
    const amount = toAmount(source.amount);
    if (amount < 0 && status !== 'refunded') {
      errors.push('The amount is negative. For a refund, mark the original payment as refunded instead.');
    }
    row.amount = Math.abs(amount);
  }

  delete row.not_income;
  if (isYes(source.not_income)) row.not_income = true;

  delete row.refunded_date;
  if (status === 'refunded' && source.refunded_date) row.refunded_date = toDay(source.refunded_date);

  return { row, errors };
};

export const toPaymentExportRow = (payment: Payment) => ({
  date: payment.date,
  client_name: asText(payment.client_name),
  amount: payment.amount.toString(),
  method: payment.method,
  reference: asText(payment.reference || ''),
  description: asText(payment.description || ''),
  status: payment.status,
  refunded_date: payment.refunded_date || '',
  // A number names the invoice on any install; an id does not.
  invoice_number: asText(payment.invoice_number || ''),
  not_income: payment.not_income ? 'yes' : ''
});
