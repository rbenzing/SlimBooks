/**
 * How a CSV row becomes a payment. A wrong guess here puts money in the books
 * that never arrived.
 */

import { describe, it, expect } from 'vitest';
import { mapPaymentRow, toPaymentExportRow } from '@/utils/data/paymentImport.util';
import type { Payment } from '@/types';

const COLUMNS = ['date', 'client_name', 'amount', 'method', 'status', 'refunded_date'];
const mappings = COLUMNS.map(key => ({ dbField: key, csvField: key }));
const map = (over: Record<string, string> = {}) => mapPaymentRow(
  { date: '2026-03-10', client_name: 'Acme', amount: '$1,200.50', method: 'Check', status: 'paid', ...over },
  mappings
);

describe('payment CSV rows', () => {
  it('reads an ordinary receipt', () => {
    expect(map()).toEqual({
      row: { date: '2026-03-10', client_name: 'Acme', amount: 1200.5, method: 'check', status: 'received' },
      errors: []
    });
  });

  it.each(['unpaid', 'Not paid', 'not received', 'incomplete', 'partially refunded', 'whatever', ''])(
    'does not count %j as money received', status => {
      expect(map({ status }).row.status).toBe('pending');
    });

  it.each([['Completed', 'received'], ['succeeded', 'received'], ['Declined', 'failed'], ['Refunded', 'refunded']])(
    'reads %j as %s', (status, expected) => {
      expect(map({ status }).row.status).toBe(expected);
    });

  it.each(['-50', '(50.00)', '-$50'])('refuses %j, which would otherwise be booked as income', amount => {
    expect(map({ amount }).errors.join()).toMatch(/negative/i);
  });

  it('takes a negative amount on a refunded row as the sum returned', () => {
    const { row, errors } = map({ amount: '-50', status: 'refunded', refunded_date: '2026-04-01' });

    expect(errors).toEqual([]);
    expect(row).toMatchObject({ amount: 50, status: 'refunded', refunded_date: '2026-04-01' });
  });

  it('keeps a refund date only on a refunded row', () => {
    expect(map({ refunded_date: '2026-04-01' }).row).not.toHaveProperty('refunded_date');
  });

  it('keeps a Stripe payment a Stripe payment', () => {
    expect(map({ method: 'stripe' }).row.method).toBe('stripe');
  });

  it('exports the day a refund was made', () => {
    const payment = {
      date: '2026-03-10', client_name: 'Acme', amount: 50, method: 'check',
      status: 'refunded', refunded_date: '2026-04-01'
    } as Payment;

    expect(toPaymentExportRow(payment).refunded_date).toBe('2026-04-01');
  });
});
