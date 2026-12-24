/** A row the import leaves out must be reported, not dropped. */

import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { authenticatedFetch } = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));

vi.mock('@/utils/api', () => ({ authenticatedFetch }));
vi.mock('@/hooks/useFiscalSettings.hook', () => ({
  useFiscalSettings: () => ({ fiscalYearStartMonth: 1 })
}));
vi.mock('@/components/ui/FormattedCurrency', () => ({
  FormattedCurrency: ({ amount }: { amount: number }) => <span>${amount}</span>
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { PaymentImportExport } from '@/components/payments/PaymentImportExport';

const CSV = [
  'When,Who,Sum',
  '2026-03-10,Acme,-20',
  '2026-03-11,Acme,30',
  '2026-03-12,Acme,40'
].join('\n');

describe('importing payments', () => {
  it('names the rows it did not send, and those the server refused, by their line in the file', async () => {
    authenticatedFetch.mockResolvedValue({
      json: async () => ({
        success: true,
        data: { imported: 1, failed: 1, errors: ['Payment 2: Invalid date format'], span: null }
      })
    });
    const { container } = render(<PaymentImportExport onClose={vi.fn()} onImportComplete={vi.fn()} />);

    fireEvent.click(screen.getByText('Import Payments'));
    fireEvent.change(container.ownerDocument.querySelector('input[type="file"]')!, {
      target: { files: [new File([CSV], 'p.csv', { type: 'text/csv' })] }
    });
    await screen.findByText('Map CSV Fields');

    const selects = screen.getAllByRole('combobox');
    ['When', 'Who', 'Sum'].forEach((column, index) => {
      fireEvent.change(selects[index]!, { target: { value: column } });
    });
    fireEvent.click(screen.getByText('Generate Preview'));
    fireEvent.click(screen.getByRole('button', { name: 'Import Payments' }));

    expect(await screen.findByText(/Row 2: .*negative/i)).toBeTruthy();
    expect(screen.getByText('Row 4: Invalid date format')).toBeTruthy();
    await waitFor(() => expect(screen.getByText('Failed').nextSibling?.textContent).toBe('2'));
  });
});
