/**
 * What a stored invoice is worth: `amount` is the subtotal and `total_amount`
 * is what the client owes, and line items are saved as unit_price/total.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Invoice } from '@/types';

const { authenticatedFetch } = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ isAdmin: false }) }));
vi.mock('@/utils/api', () => ({ authenticatedFetch, getToken: () => 't', API_BASE: '/api' }));
vi.mock('@/services/sqlite.svc', () => ({ sqliteService: { isReady: () => false, getSetting: vi.fn() } }));
vi.mock('@/services/pdf.svc', () => ({ pdfService: {} }));
vi.mock('@/hooks/useRuntimeConfig.hook', () => ({ useRuntimeConfig: () => ({ data: undefined }) }));
vi.mock('@/hooks/useSettings.hook', () => ({
  useCompanySettings: () => ({ settings: { companyName: 'Me' }, isLoading: false }),
  useAppearanceSettings: () => ({ settings: {}, isLoading: false })
}));
vi.mock('@/hooks/useFiscalSettings.hook', () => ({
  useFiscalSettings: () => ({ fiscalYearStartMonth: 1, accountingMethod: 'accrual' })
}));
vi.mock('@/hooks/useRememberedPeriod.hook', () => ({
  useRememberedPeriod: () => ['custom', { start: new Date(2026, 0, 1), end: new Date(2026, 11, 31) }, vi.fn()]
}));
vi.mock('@/components/DashboardChart', () => ({ default: () => null }));

import { InvoiceViewModal } from '@/components/invoices/InvoiceViewModal';
import { InvoicesTab } from '@/components/invoices/InvoicesTab';
import { DashboardOverview } from '@/components/DashboardOverview';

const invoice = {
  id: 1,
  invoice_number: 'INV-001',
  client_id: 1,
  client_name: null,
  amount: 300,
  tax_amount: 30,
  shipping_amount: 5,
  total_amount: 335,
  status: 'paid',
  due_date: '2026-07-01',
  issue_date: '2026-06-01',
  created_at: Date.parse('2026-06-03T12:00:00Z'),
  line_items: JSON.stringify([{ id: 1, description: 'Consulting', quantity: 2, unit_price: 150, total: 300 }])
} as unknown as Invoice;

beforeEach(() => {
  vi.clearAllMocks();
  authenticatedFetch.mockResolvedValue({
    ok: true,
    json: async () => ({ success: true, data: { invoices: [invoice], pagination: {} } })
  });
});

describe('InvoiceViewModal', () => {
  it('shows each saved line, the subtotal and the total owed', async () => {
    render(<InvoiceViewModal invoice={invoice} isOpen onClose={() => {}} />);

    expect(await screen.findByText('$150.00')).toBeInTheDocument();
    // The line amount and the subtotal
    expect(screen.getAllByText('$300.00')).toHaveLength(2);
    expect(screen.getByText('$335.00')).toBeInTheDocument();
    expect(screen.queryByText('$265.00')).not.toBeInTheDocument();
    // Dated when it was issued, not when the row was written
    expect(screen.getByText('06/01/2026')).toBeInTheDocument();
  });
});

describe('InvoicesTab', () => {
  it('lists the total owed, even for an invoice whose client is gone', async () => {
    render(
      <MemoryRouter>
        <InvoicesTab />
      </MemoryRouter>
    );

    expect(await screen.findByText('INV-001')).toBeInTheDocument();
    expect((await screen.findAllByText('$335.00')).length).toBeGreaterThan(0);
    expect(screen.queryByText('$300.00')).not.toBeInTheDocument();
  });

  it('still counts an overdue invoice as money waiting to come in', async () => {
    authenticatedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, data: { invoices: [{ ...invoice, status: 'overdue' }], pagination: {} } })
    });

    render(
      <MemoryRouter>
        <InvoicesTab />
      </MemoryRouter>
    );

    await screen.findByText('INV-001');
    const pending = screen.getByText('Pending Amount').parentElement!;
    await waitFor(() => expect(pending).toHaveTextContent('$335.00'));
  });
});

describe('DashboardOverview', () => {
  it('shows the revenue the server counts and lists recent invoices at the total owed', async () => {
    authenticatedFetch.mockImplementation(async (url: string) => ({
      ok: true,
      json: async () => ({
        success: true,
        data: url === '/api/reports/generate/revenue'
          ? [{ date: '2026-06-01', amount: 305 }]
          : { invoices: [invoice], pagination: {} }
      })
    }));
    render(
      <MemoryRouter>
        <DashboardOverview />
      </MemoryRouter>
    );

    // 305 is the sale without its sales tax; the invoice itself is still worth 335.
    expect((await screen.findAllByText('$305.00')).length).toBeGreaterThan(0);
    expect(screen.getByText('$335.00')).toBeInTheDocument();
    expect(screen.queryByText('$300.00')).not.toBeInTheDocument();
  });
});
