/** The tax-year summary: what each Schedule C line is made of, and what it leaves out. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type * as csv from '@/utils/data/import-export.util';

const { authenticatedFetch, exportToCSV } = vi.hoisted(() => ({
  authenticatedFetch: vi.fn(), exportToCSV: vi.fn()
}));

vi.mock('@/utils/api', () => ({ authenticatedFetch, getToken: () => 't', API_BASE: '/api' }));
vi.mock('@/services/sqlite.svc', () => ({ sqliteService: { isReady: () => true, getSetting: vi.fn().mockResolvedValue(null) } }));
vi.mock('@/hooks/useFiscalSettings.hook', () => ({
  useFiscalSettings: () => ({ fiscalYearStartMonth: 1, accountingMethod: 'cash' })
}));
vi.mock('@/utils/data/import-export.util', async importActual => ({
  ...await importActual<typeof csv>(), exportToCSV
}));

import { TaxYearReport } from '@/components/reports/TaxYearReport';

const row = (over: Record<string, unknown>) => ({
  date: '2026-02-01', kind: 'expense', party: '', category: '', line: null, group: null, description: '',
  reference: '', amount: 0, counted: 0, salesTax: 0, status: 'approved', expense_id: null, receipts: 0, payment_method: '', receipt_files: [], ...over
});
const group = (over: Record<string, unknown>) => ({
  key: '', line: null, label: '', amount: 0, deductible: 0, count: 0, withoutReceipt: 0, categories: [], ...over
});

const payload = {
  year: 2026,
  accountingMethod: 'cash',
  income: { grossReceipts: 1000, returns: 0, net: 1000, salesTax: 80 },
  lines: [group({ key: '24b', line: '24b', label: 'Deductible meals', amount: 40, deductible: 20, count: 1, withoutReceipt: 1 })],
  notDeductible: group({ key: 'not-deductible', label: 'Not deductible' }),
  undecided: group({ key: 'undecided', label: 'Needs a decision', amount: 900, count: 1 }),
  totalDeductible: 20,
  incomeLessExpenses: 980,
  transactions: [
    row({ party: 'Corner Cafe', category: 'Meals', line: '24b', group: '24b', amount: 40, counted: 20 }),
    row({ party: 'Camera Shop', category: 'Equipment', group: 'undecided', amount: 900 })
  ]
};

const reply = (data: unknown) => ({ ok: true, json: async () => ({ success: true, data }) });

beforeEach(() => {
  vi.clearAllMocks();
  authenticatedFetch.mockResolvedValue(reply(payload));
});

const show = async () => {
  render(<TaxYearReport onBack={() => {}} />);
  await screen.findByRole('button', { name: /deductible meals/i });
};

describe('TaxYearReport', () => {
  it('asks for a calendar year on the accounting method in settings', async () => {
    await show();

    const body = JSON.parse(authenticatedFetch.mock.calls[0]![1].body);
    expect(authenticatedFetch.mock.calls[0]![0]).toBe('/api/reports/generate/tax-year');
    expect(body).toEqual({ year: new Date().getMonth() < 4 ? new Date().getFullYear() - 1 : new Date().getFullYear(), accountingMethod: 'cash' });
  });

  it('asks again when the method changes', async () => {
    await show();

    fireEvent.change(screen.getByLabelText(/accounting method/i), { target: { value: 'accrual' } });

    await waitFor(() => expect(JSON.parse(authenticatedFetch.mock.lastCall![1].body).accountingMethod).toBe('accrual'));
  });

  it('opens a line to show the expenses behind it', async () => {
    await show();
    expect(screen.queryByText('Corner Cafe')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: /deductible meals/i }));

    expect(screen.getByText('Corner Cafe')).toBeInTheDocument();
    expect(screen.queryByText('Camera Shop')).toBeNull();
  });

  it('offers no year before 2023', async () => {
    await show();

    const years = [...(screen.getByLabelText(/tax year/i) as HTMLSelectElement).options].map(o => Number(o.value));

    expect(Math.min(...years)).toBe(2023);
    expect(Math.max(...years)).toBe(new Date().getFullYear());
  });

  it.each([[/line 1\b/i, 'Big Client', 'Refunded Client'], [/line 2\b/i, 'Refunded Client', 'Big Client']])(
    'opens income %s to show what is in it', async (name, shown, other) => {
      authenticatedFetch.mockResolvedValue(reply({
        ...payload,
        income: { grossReceipts: 1000, returns: 100, net: 900, salesTax: 80 },
        transactions: [
          ...payload.transactions,
          row({ kind: 'income', line: '1', party: 'Big Client', reference: 'INV-7', amount: 1080, counted: 1000 }),
          row({ kind: 'refund', line: '2', party: 'Refunded Client', amount: -108, counted: -100 })
        ]
      }));
      await show();
      expect(screen.queryByText(shown)).toBeNull();

      fireEvent.click(screen.getByRole('button', { name }));

      expect(screen.getByText(shown)).toBeInTheDocument();
      expect(screen.queryByText(other)).toBeNull();
    });

  it('says how the figures were worked out and what they leave out', async () => {
    await show();

    expect(screen.getByText(/counted on the day it was received/i)).toBeInTheDocument();
    for (const missing of [/depreciation/i, /home office/i, /cost of goods sold/i, /mileage/i, /self-employment tax/i]) {
      expect(screen.getByText(missing)).toBeInTheDocument();
    }
  });

  it('downloads every transaction', async () => {
    await show();

    fireEvent.click(screen.getByRole('button', { name: /download csv/i }));

    const [rows, filename] = exportToCSV.mock.calls[0]!;
    expect(rows[0]).toHaveProperty('Payment method');
    expect(rows[0]).toHaveProperty('Receipt files');
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ Party: 'Corner Cafe', Amount: '40.00', Counted: '20.00', 'Schedule C line': '24b' });
    expect(filename).toBe('tax-transactions-2026-cash.csv');
  });

  it('shows why there is no report rather than an empty one', async () => {
    authenticatedFetch.mockRejectedValue(new Error('Server unavailable'));

    render(<TaxYearReport onBack={() => {}} />);

    expect(await screen.findByRole('alert')).toHaveTextContent('Server unavailable');
  });
});
