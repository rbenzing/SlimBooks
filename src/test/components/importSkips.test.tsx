/** Expense and client imports must name the rows they leave out, not drop them. */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, configure } from '@testing-library/react';

const { authenticatedFetch } = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));

vi.mock('@/utils/api', () => ({ authenticatedFetch }));
vi.mock('@/hooks/useFiscalSettings.hook', () => ({
  useFiscalSettings: () => ({ fiscalYearStartMonth: 1 })
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { ExpenseImportExport } from '@/components/expenses/ExpenseImportExport';
import { ClientImportExport } from '@/components/clients/ClientImportExport';

/** `columns` is the CSV column for each field in panel order, or '' to leave it unmapped. */
const upload = async (container: HTMLElement, opener: string, columns: string[], lines: string[]) => {
  fireEvent.click(screen.getByText(opener));
  fireEvent.change(container.ownerDocument.querySelector('input[type="file"]')!, {
    target: { files: [new File([lines.join('\n')], 'f.csv', { type: 'text/csv' })] }
  });
  await screen.findByText('Map CSV Fields');
  screen.getAllByRole('combobox').slice(0, columns.length).forEach((select, index) => {
    fireEvent.change(select, { target: { value: columns[index] } });
  });
  fireEvent.click(screen.getByText('Generate Preview'));
  fireEvent.click(screen.getByRole('button', { name: opener }));
};

const sent = (key: string) => (JSON.parse((authenticatedFetch.mock.calls[0] as [string, { body: string }])[1].body) as
  Record<string, Array<Record<string, unknown>>>)[key]!;

// These render a whole panel and read a file, which in a full run can take
// longer than the one second Testing Library waits by default.
configure({ asyncUtilTimeout: 4000 });

beforeEach(() => {
  vi.clearAllMocks();
  authenticatedFetch.mockResolvedValue({
    json: async () => ({ success: true, data: { imported: 1, failed: 0, errors: [], span: null } })
  });
});

describe('importing expenses', () => {
  const open = () => render(<ExpenseImportExport onClose={vi.fn()} onImportComplete={vi.fn()} />);
  const header = 'date,vendor,description,amount,category';

  it('names the rows it did not send, and does not turn a credit into a cost', async () => {
    const { container } = open();

    await upload(container, 'Import Expenses', ['date', 'vendor', 'amount', 'category', 'description'], [
      header,
      '2026-03-10,Acme,Paper,40,Supplies',
      '2026-03-11,Acme,Returned paper,-15,Supplies',
      ',Acme,Undated,30,Supplies',
      '2026-03-13,Acme,Reversal,(12.00),Supplies'
    ]);

    expect(await screen.findByText(/Row 3: .*credit or refund/i)).toBeTruthy();
    expect(screen.getByText(/Row 4: .*date is required/i)).toBeTruthy();
    expect(screen.getByText(/Row 5: .*credit or refund/i)).toBeTruthy();
    expect(sent('expenses')).toHaveLength(1);
    await waitFor(() => expect(screen.getByText('Failed').nextSibling?.textContent).toBe('3'));
  });

  // Banks commonly export money going out as negative figures throughout.
  it('reads a file of negative amounts as money spent', async () => {
    const { container } = open();

    await upload(container, 'Import Expenses', ['date', 'vendor', 'amount', 'category', 'description'], [
      header, '2026-03-10,Acme,Paper,-40,Supplies', '2026-03-11,Acme,Ink,-15,Supplies'
    ]);

    await waitFor(() => expect(authenticatedFetch).toHaveBeenCalled());
    expect(sent('expenses').map(expense => expense.amount)).toEqual([40, 15]);
  });
});

describe('importing a bank export that has deposits in it', () => {
  const open = () => render(<ExpenseImportExport onClose={vi.fn()} onImportComplete={vi.fn()} />);
  const columns = ['date', 'vendor', 'amount', 'category', 'description'];
  const lines = [
    'date,vendor,description,amount,category',
    '2026-03-10,Acme,Paper,-50,Supplies',
    '2026-03-11,Acme,Ink,-20,Supplies',
    '2026-03-12,Client,Deposit,1000,Supplies'
  ];

  it('takes the sign most rows carry as money spent', async () => {
    const { container } = open();

    await upload(container, 'Import Expenses', columns, lines);

    await waitFor(() => expect(authenticatedFetch).toHaveBeenCalled());
    expect(sent('expenses').map(expense => expense.amount)).toEqual([50, 20]);
  });

  it('lets the person say which sign is money spent', async () => {
    const { container } = open();
    fireEvent.click(screen.getByText('Import Expenses'));
    fireEvent.change(container.ownerDocument.querySelector('input[type="file"]')!, {
      target: { files: [new File([lines.join('\n')], 'f.csv', { type: 'text/csv' })] }
    });
    await screen.findByText('Map CSV Fields');
    screen.getAllByRole('combobox').slice(0, columns.length).forEach((select, index) => {
      fireEvent.change(select, { target: { value: columns[index] } });
    });

    fireEvent.change(screen.getByLabelText('Money spent is written as'), { target: { value: 'positive' } });
    fireEvent.click(screen.getByText('Generate Preview'));
    fireEvent.click(screen.getByRole('button', { name: 'Import Expenses' }));

    await waitFor(() => expect(authenticatedFetch).toHaveBeenCalled());
    expect(sent('expenses').map(expense => expense.amount)).toEqual([1000]);
  });
});

describe('importing clients', () => {
  it('names the rows it did not send', async () => {
    const { container } = render(<ClientImportExport onClose={vi.fn()} onImportComplete={vi.fn()} />);

    await upload(container, 'Import Clients', ['name', '', '', 'email'], ['name,email', 'Acme,a@example.com', ',b@example.com']);

    expect(await screen.findByText(/Row 3: .*name is required/i)).toBeTruthy();
    expect(sent('clients')).toHaveLength(1);
  });
});
