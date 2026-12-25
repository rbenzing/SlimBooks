/** The fields that change money or tax survive an export followed by an import. */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, configure } from '@testing-library/react';
import type * as csv from '@/utils/data/import-export.util';

const { authenticatedFetch, exportToCSV } = vi.hoisted(() => ({ authenticatedFetch: vi.fn(), exportToCSV: vi.fn() }));

vi.mock('@/utils/api', () => ({ authenticatedFetch }));
vi.mock('@/hooks/useFiscalSettings.hook', () => ({ useFiscalSettings: () => ({ fiscalYearStartMonth: 1 }) }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/utils/data/import-export.util', async importActual => ({
  ...await importActual<typeof csv>(), exportToCSV
}));

import { ExpenseImportExport } from '@/components/expenses/ExpenseImportExport';
import { ClientImportExport } from '@/components/clients/ClientImportExport';
import { PaymentImportExport } from '@/components/payments/PaymentImportExport';
import { CLIENT_FIELDS, EXPENSE_FIELDS, PAYMENT_FIELDS } from '@/types';

const fieldsOf = { expenses: EXPENSE_FIELDS, payments: PAYMENT_FIELDS, clients: CLIENT_FIELDS };

const panels = [
  {
    name: 'expenses', Panel: ExpenseImportExport, open: 'Export Expenses', load: 'Import Expenses', key: 'expenses',
    listed: { data: { data: [{ id: 1, date: '2026-03-10', vendor: 'Acme', category: 'Travel', amount: 40,
      description: 'Fare', status: 'rejected', notes: '=not a claim', is_billable: 1 },
    // The expense form does not ask for a description.
    { id: 2, date: '2026-03-11', vendor: 'Globex', category: 'Travel', amount: 12, description: '' }] } },
    kept: { status: 'rejected', notes: '=not a claim', is_billable: true }
  },
  {
    name: 'payments', Panel: PaymentImportExport, open: 'Export Payments', load: 'Import Payments', key: 'payments',
    listed: { data: { payments: [{ id: 1, date: '2026-03-10', client_name: 'Acme', amount: 55, method: 'check',
      status: 'received', invoice_id: 7, invoice_number: 'INV-7' }, { id: 2, date: '2026-03-11', client_name: 'Me',
      amount: 500, method: 'cash', status: 'received', not_income: 1 }] } },
    kept: { invoice_number: 'INV-7' }
  },
  {
    name: 'clients', Panel: ClientImportExport, open: 'Export Clients', load: 'Import Clients', key: 'clients',
    listed: { data: [{ id: 1, name: 'Acme', email: 'a@b.co', phone: '+1 555 0100', tax_id: '12-3456789', notes: 'net 30' }] },
    kept: { phone: '+1 555 0100', tax_id: '12-3456789', notes: 'net 30' }
  }
] as const;

// These render a whole panel and read a file, which in a full run can take
// longer than the one second Testing Library waits by default.
configure({ asyncUtilTimeout: 4000 });

beforeEach(() => vi.clearAllMocks());

describe.each(panels)('$name through CSV', ({ Panel, open, load, key, listed, kept }) => {
  it('comes back with everything that changes money or tax', async () => {
    const actual = await vi.importActual<typeof csv>('@/utils/data/import-export.util');
    authenticatedFetch.mockResolvedValue({ json: async () => ({ success: true, ...listed }) });
    const exported = render(<Panel onClose={vi.fn()} onImportComplete={vi.fn()} />);
    fireEvent.click(screen.getByText(open));
    fireEvent.click(screen.getByRole('button', { name: 'Download CSV' }));
    await waitFor(() => expect(exportToCSV).toHaveBeenCalled());
    exported.unmount();

    let file: Blob | undefined;
    URL.createObjectURL = vi.fn((blob: Blob) => { file = blob; return 'blob:x'; }) as never;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    actual.exportToCSV(exportToCSV.mock.calls[0]![0], 'f.csv');

    authenticatedFetch.mockReset().mockResolvedValue({
      json: async () => ({ success: true, data: { imported: 1, failed: 0, errors: [], span: null } })
    });
    const { container } = render(<Panel onClose={vi.fn()} onImportComplete={vi.fn()} />);
    fireEvent.click(screen.getByText(load));
    fireEvent.change(container.ownerDocument.querySelector('input[type="file"]')!, {
      target: { files: [new File([await file!.text()], 'f.csv', { type: 'text/csv' })] }
    });
    await screen.findByText('Map CSV Fields');
    // Columns are named for their fields, so each picks its own.
    const selects = screen.getAllByRole('combobox') as HTMLSelectElement[];
    fieldsOf[key].forEach((field, index) => {
      const select = selects[index]!;
      if ([...select.options].some(option => option.value === field.key)) {
        fireEvent.change(select, { target: { value: field.key } });
      }
    });
    fireEvent.click(screen.getByText('Generate Preview'));
    fireEvent.click(screen.getByRole('button', { name: load }));
    await waitFor(() => expect(authenticatedFetch).toHaveBeenCalled());

    const sent = JSON.parse((authenticatedFetch.mock.calls[0] as [string, { body: string }])[1].body)[key];
    expect(sent[0]).toMatchObject(kept);
    if (key === 'expenses') expect(sent[1]).toMatchObject({ vendor: 'Globex', amount: 12 });
    if (key === 'payments') expect(sent[1]).toMatchObject({ not_income: true });
  });
});
