// The year's books arranged the way a sole proprietor's Schedule C asks for them.
// Database-free: ReportService reads the rows, this does the arithmetic.

import { printedLine, SCHEDULE_C_LINES, taxTreatmentOf, type ScheduleCLine } from '../shared/scheduleC.util.js';
import type { TaxGroup, TaxTransaction, TaxYearReportData } from '../types/api.types.js';

export interface IncomeEntry {
  date: string;
  /** Revenue without sales tax; negative for money refunded. */
  amount: number;
  /** The money itself, sales tax included. */
  received: number;
  client_name?: string | null | undefined;
  invoice_number?: string | null | undefined;
  reference?: string | null;
  method?: string | null;
}

export interface TaxExpense {
  id: number;
  date: string;
  amount: number;
  category?: string | null;
  vendor?: string | null;
  description?: string | null;
  status?: string | null;
  receipt_files: string[];
}

export const toCents = (amount: number): number => Math.round(amount * 100) / 100;

const sum = <T>(rows: T[], of: (row: T) => number): number =>
  toCents(rows.reduce((total, row) => total + of(row), 0));

const fromIncome = (entry: IncomeEntry): TaxTransaction => {
  const amount = toCents(entry.received);
  const counted = toCents(entry.amount);
  const refund = amount < 0;
  return {
    date: entry.date,
    kind: refund ? 'refund' : 'income',
    party: entry.client_name ?? '',
    category: '',
    // Line 1 is gross receipts, line 2 returns and allowances.
    line: refund ? '2' : '1',
    group: null,
    description: '',
    reference: [entry.invoice_number, entry.reference].filter(Boolean).join(' '),
    amount,
    counted,
    salesTax: toCents(amount - counted),
    status: '',
    expense_id: null,
    receipts: 0,
    payment_method: entry.method ?? '',
    receipt_files: []
  };
};

const fromExpense = (expense: TaxExpense, year: number): TaxTransaction => {
  const { line: onForm, deductibleShare } = taxTreatmentOf(expense.category ?? undefined);
  const line = onForm && printedLine(onForm, year);
  const amount = toCents(Number(expense.amount) || 0);
  const status = expense.status || 'pending';
  const group = status === 'rejected' ? null : line ?? (deductibleShare === 0 ? 'not-deductible' : 'undecided');
  return {
    date: expense.date,
    kind: 'expense',
    party: expense.vendor ?? '',
    category: expense.category || 'Uncategorized',
    line,
    group,
    description: expense.description ?? '',
    reference: '',
    amount,
    // Rounded per expense, so the list adds up to the line.
    counted: group === null ? 0 : toCents(amount * (deductibleShare ?? 0)),
    salesTax: 0,
    status,
    expense_id: expense.id,
    receipts: expense.receipt_files.length,
    payment_method: '',
    receipt_files: expense.receipt_files
  };
};

const groupOf = (key: string, line: string | null, label: string, rows: TaxTransaction[]): TaxGroup => {
  const own = rows.filter(row => row.group === key);
  return {
    key,
    line,
    label,
    amount: sum(own, row => row.amount),
    deductible: sum(own, row => row.counted),
    count: own.length,
    withoutReceipt: own.filter(row => row.receipts === 0).length,
    categories: [...new Set(own.map(row => row.category))].sort().map(category => {
      const inCategory = own.filter(row => row.category === category);
      return { category, amount: sum(inCategory, row => row.amount), deductible: sum(inCategory, row => row.counted) };
    })
  };
};

export const buildTaxYear = (
  year: number,
  accountingMethod: 'cash' | 'accrual',
  entries: IncomeEntry[],
  expenses: TaxExpense[]
): TaxYearReportData => {
  const incomeRows = entries.map(fromIncome);
  const expenseRows = expenses.map(expense => fromExpense(expense, year));

  const grossReceipts = sum(incomeRows.filter(row => row.kind === 'income'), row => row.counted);
  const returns = sum(incomeRows.filter(row => row.kind === 'refund'), row => -row.counted);
  const net = toCents(grossReceipts - returns);

  // Form order: 8, 9 ... 16c, 17 ... 27b.
  const lines = Object.entries(SCHEDULE_C_LINES)
    .sort(([a], [b]) => a.localeCompare(b, 'en', { numeric: true }))
    .map(([key, label]) => {
      const line = printedLine(key as ScheduleCLine, year);
      return groupOf(line, line, label, expenseRows);
    })
    .filter(group => group.count > 0);
  const totalDeductible = sum(lines, group => group.deductible);

  return {
    year,
    accountingMethod,
    income: { grossReceipts, returns, net, salesTax: sum(incomeRows, row => row.salesTax) },
    lines,
    notDeductible: groupOf('not-deductible', null, 'Not deductible', expenseRows),
    undecided: groupOf('undecided', null, 'Needs a decision', expenseRows),
    totalDeductible,
    incomeLessExpenses: toCents(net - totalDeductible),
    transactions: [...incomeRows, ...expenseRows].sort((a, b) => a.date.localeCompare(b.date))
  };
};
