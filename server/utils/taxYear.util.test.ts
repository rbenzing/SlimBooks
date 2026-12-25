import { describe, it, expect } from 'vitest';
import { buildTaxYear, type IncomeEntry, type TaxExpense } from './taxYear.util.js';

const income = (over: Partial<IncomeEntry> = {}): IncomeEntry => ({
  date: '2026-03-01', amount: 100, received: 100, client_name: 'Acme', ...over
});

let nextId = 0;
const expense = (over: Partial<TaxExpense> = {}): TaxExpense => ({
  id: ++nextId, date: '2026-03-02', amount: 50, category: 'Office Supplies',
  vendor: 'Staples', status: 'approved', receipt_files: ['r.pdf'], ...over
});

const build = (entries: IncomeEntry[], expenses: TaxExpense[]) =>
  buildTaxYear(2026, 'cash', entries, expenses);

describe('buildTaxYear', () => {
  it('shows refunds apart from gross receipts, and sales tax in neither', () => {
    const report = build([
      income({ amount: 100, received: 110 }),
      income({ amount: -20, received: -22 })
    ], []);

    expect(report.income).toEqual({ grossReceipts: 100, returns: 20, net: 80, salesTax: 8 });
  });

  it('totals each line in form order and halves meals', () => {
    const report = build([income({ amount: 1000, received: 1000 })], [
      expense({ category: 'Interest', amount: 10 }),
      expense({ category: 'Meals', amount: 40.25 }),
      expense({ category: 'Marketing', amount: 30 }),
      expense({ category: 'Office Supplies', amount: 5 }),
      expense({ category: 'Office Supplies', amount: 6, receipt_files: [] })
    ]);

    expect(report.lines.map(l => [l.key, l.amount, l.deductible, l.count, l.withoutReceipt])).toEqual([
      ['8', 30, 30, 1, 0],
      ['16c', 10, 10, 1, 0],
      ['18', 11, 11, 2, 1],
      ['24b', 40.25, 20.13, 1, 0]
    ]);
    expect(report.totalDeductible).toBe(71.13);
    expect(report.incomeLessExpenses).toBe(928.87);
  });

  it('itemises the categories that share a line', () => {
    const report = build([], [
      expense({ category: 'Other', amount: 3 }),
      expense({ category: 'Software & Subscriptions', amount: 12 })
    ]);

    expect(report.lines).toHaveLength(1);
    expect(report.lines[0]!.categories).toEqual([
      { category: 'Other', amount: 3, deductible: 3 },
      { category: 'Software & Subscriptions', amount: 12, deductible: 12 }
    ]);
  });

  it('keeps what is not deductible and what needs a decision off every line', () => {
    const report = build([], [
      expense({ category: 'Entertainment', amount: 70 }),
      expense({ category: 'Equipment', amount: 900 }),
      expense({ category: 'Meals & Entertainment', amount: 15 })
    ]);

    expect(report.lines).toEqual([]);
    expect(report.notDeductible).toMatchObject({ key: 'not-deductible', amount: 70, deductible: 0 });
    expect(report.undecided).toMatchObject({ key: 'undecided', amount: 915, deductible: 0, count: 2 });
    expect(report.totalDeductible).toBe(0);
  });

  it('lists a rejected expense but counts none of it', () => {
    const report = build([], [expense({ amount: 25, status: 'rejected' })]);

    expect(report.lines).toEqual([]);
    expect(report.transactions).toEqual([
      expect.objectContaining({ kind: 'expense', amount: 25, counted: 0, status: 'rejected', group: null })
    ]);
  });

  it('lists every transaction by day, with counted amounts that add up to the totals', () => {
    const report = build(
      [income({ date: '2026-05-01', invoice_number: 'INV-2', reference: 'chk 9' })],
      [expense({ date: '2026-04-01', category: 'Meals', amount: 10, description: 'Lunch' })]
    );

    expect(report.transactions.map(t => [t.date, t.kind, t.party, t.line, t.counted])).toEqual([
      ['2026-04-01', 'expense', 'Staples', '24b', 5],
      ['2026-05-01', 'income', 'Acme', '1', 100]
    ]);
    expect(report.transactions[1]).toMatchObject({ reference: 'INV-2 chk 9' });
  });
});
