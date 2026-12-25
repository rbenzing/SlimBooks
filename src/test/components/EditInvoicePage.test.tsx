/**
 * EditInvoicePage Component Tests
 *
 * Covers the load path that previously rendered "Invoice not found" for every
 * invoice, plus the field-hydration bugs that survive that fix:
 *  - `authenticatedFetch` resolves to a `Response`, so the body must be read
 *    with `.json()`; reading `.data` off the Response yields `undefined`.
 *  - `due_date` arrives as a full ISO-8601 timestamp but `<input type="date">`
 *    only accepts `yyyy-MM-dd`.
 *  - A freshly loaded form must not report itself as dirty.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { Invoice, Client } from '@/types';

const { authenticatedFetch } = vi.hoisted(() => ({
  authenticatedFetch: vi.fn()
}));

vi.mock('@/utils/api', () => ({ authenticatedFetch }));

vi.mock('@/services/sqlite.svc', () => ({
  sqliteService: {
    isReady: () => true,
    getSetting: vi.fn().mockResolvedValue(null)
  }
}));

vi.mock('@/utils/emailConfig.util', () => ({
  getEmailConfigurationStatus: vi.fn().mockResolvedValue({
    canSendEmails: false,
    isConfigured: false
  })
}));

vi.mock('@/services/pdf.svc', () => ({
  pdfService: { downloadInvoicePDF: vi.fn() }
}));

vi.mock('@/services/invoices.svc', () => ({
  invoiceService: {
    updateEmailStatus: vi.fn(),
    sendInvoiceEmail: vi.fn(),
    markInvoiceAsSent: vi.fn()
  }
}));

vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn() }
}));

import { EditInvoicePage } from '@/components/invoices/EditInvoicePage';
import { invoiceService } from '@/services/invoices.svc';
import { sqliteService } from '@/services/sqlite.svc';
import { clearCurrencyCache } from '@/utils/formatting';
import { getEmailConfigurationStatus } from '@/utils/emailConfig.util';

const client: Client = {
  id: 1,
  name: 'Acme Corporation',
  email: 'contact@acme.com',
  phone: '(555) 123-4567',
  company: 'Acme Corporation',
  created_at: Date.parse('2026-07-25'),
  updated_at: Date.parse('2026-07-25')
};

const invoice = {
  id: 1,
  invoice_number: 'INV-001',
  client_id: 1,
  amount: 1500,
  tax_amount: 120,
  total_amount: 1620,
  status: 'sent',
  // The API returns a full ISO-8601 timestamp, not a calendar date.
  due_date: '2026-08-24T21:03:26.651Z',
  notes: 'Sample invoice for development',
  line_items: JSON.stringify([
    { id: 1, description: 'Consulting', quantity: 10, unit_price: 150, total: 1500 }
  ])
} as unknown as Invoice;

/** Minimal stand-in for the `Response` that `authenticatedFetch` resolves to. */
const jsonResponse = (body: unknown): Response =>
  ({ ok: true, status: 200, json: async () => body }) as Response;

const mockApi = (overrides: Record<string, unknown> = {}) => {
  authenticatedFetch.mockImplementation(async (url: string) => {
    if (url.startsWith('/api/invoices/')) {
      return jsonResponse({ success: true, data: { ...invoice, ...overrides } });
    }
    if (url === '/api/clients') {
      return jsonResponse({ success: true, data: [client] });
    }
    return jsonResponse({ success: true, data: null });
  });
};

const renderPage = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } }
  });

  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/invoices/edit/1']}>
        <Routes>
          <Route path="/invoices/edit/:id" element={<EditInvoicePage />} />
        </Routes>
      </MemoryRouter>
    </QueryClientProvider>
  );
};

describe('EditInvoicePage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApi();
  });

  it('does not offer to send an overdue invoice as though it never had been', async () => {
    vi.mocked(getEmailConfigurationStatus).mockResolvedValueOnce({ canSendEmails: true, isConfigured: true } as never);
    mockApi({ status: 'overdue' });

    renderPage();

    await screen.findByDisplayValue('INV-001');
    await screen.findByDisplayValue('contact@acme.com').catch(() => null);
    await waitFor(() => expect(getEmailConfigurationStatus).toHaveBeenCalled());
    await new Promise(resolve => setTimeout(resolve, 50));
    expect(screen.queryByRole('button', { name: /send invoice/i })).not.toBeInTheDocument();
  });

  describe('Loading the invoice', () => {
    it('renders the invoice instead of "Invoice not found"', async () => {
      renderPage();

      expect(await screen.findByDisplayValue('INV-001')).toBeInTheDocument();
      expect(screen.queryByText(/invoice not found/i)).not.toBeInTheDocument();
    });

    it('reads the response body with .json() rather than a .data property', async () => {
      // Guards the original defect: `authenticatedFetch` resolves to a Response,
      // which has no `.data`, so `.data` was always undefined and the component
      // fell through to the not-found branch.
      const json = vi.fn().mockResolvedValue({ success: true, data: invoice });
      authenticatedFetch.mockImplementation(async (url: string) =>
        url.startsWith('/api/invoices/')
          ? ({ ok: true, status: 200, json } as unknown as Response)
          : jsonResponse({ success: true, data: [client] })
      );

      renderPage();

      await screen.findByDisplayValue('INV-001');
      expect(json).toHaveBeenCalled();
    });

    it('shows "Invoice not found" when the API returns no record', async () => {
      authenticatedFetch.mockResolvedValue(jsonResponse({ success: true, data: null }));

      renderPage();

      expect(await screen.findByText(/invoice not found/i)).toBeInTheDocument();
    });

    it('shows "Invoice not found" when the invoice request fails', async () => {
      authenticatedFetch.mockRejectedValue(new Error('HTTP 404: Not Found'));

      renderPage();

      expect(await screen.findByText(/invoice not found/i)).toBeInTheDocument();
    });
  });

  describe('Field hydration', () => {
    it('populates the due date input from an ISO-8601 timestamp', async () => {
      renderPage();
      await screen.findByDisplayValue('INV-001');

      // The issue date comes first, then the due date.
      const dueDate = document.querySelectorAll<HTMLInputElement>('input[type="date"]')[1];
      expect(dueDate).toBeDefined();
      expect(dueDate!.value).toBe('2026-08-24');
    });

    it('leaves the due date input empty when the record has no due date', async () => {
      mockApi({ due_date: null });

      renderPage();
      await screen.findByDisplayValue('INV-001');

      // The issue date comes first, then the due date.
      const dueDate = document.querySelectorAll<HTMLInputElement>('input[type="date"]')[1];
      expect(dueDate!.value).toBe('');
    });

    it('hydrates line items and derived totals from the record', async () => {
      renderPage();

      expect(await screen.findByDisplayValue('Consulting')).toBeInTheDocument();
      expect(screen.getAllByText('$1,500.00').length).toBeGreaterThan(0);
    });

    it('reconstructs a line item for a legacy invoice that has none', async () => {
      // Invoices predating the line_items column carry only description +
      // amount. Falling back to a blank row made the editor show a $0.00 total
      // for a $1,500 invoice, and saving wrote that 0 back over the real value.
      mockApi({ line_items: null, items: null, description: 'Consulting services' });

      renderPage();

      expect(await screen.findByDisplayValue('Consulting services')).toBeInTheDocument();

      // The line and subtotal carry the record's amount, and the total keeps the
      // tax it was issued with, whatever the settings now offer.
      expect(screen.getAllByText('$1,500.00').length).toBeGreaterThanOrEqual(2);
      expect(screen.getAllByText('$1,620.00').length).toBeGreaterThanOrEqual(1);
    });

    it('still shows one blank row when there is nothing to reconstruct from', async () => {
      mockApi({ line_items: null, items: null, description: null, amount: 0 });

      renderPage();
      await screen.findByDisplayValue('INV-001');

      expect(screen.getByPlaceholderText('Item description')).toHaveValue('');
    });

    it('selects the invoice client once clients have loaded', async () => {
      renderPage();

      expect(await screen.findByText('contact@acme.com')).toBeInTheDocument();
    });
  });

  describe('Dirty tracking', () => {
    it('does not mark a freshly loaded invoice as dirty', async () => {
      renderPage();
      await screen.findByDisplayValue('INV-001');

      // The save button is only enabled for a valid form; a pristine form must
      // not trip the unsaved-changes guard, so navigating away is unguarded.
      await waitFor(() => {
        const event = new Event('beforeunload', { cancelable: true });
        window.dispatchEvent(event);
        expect(event.defaultPrevented).toBe(false);
      });
    });
  });
});

describe('EditInvoicePage money and sending', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearCurrencyCache();
    mockApi({ status: 'draft' });
  });

  it('shows totals in the configured currency', async () => {
    vi.mocked(sqliteService.getSetting).mockImplementation(async (key: string) =>
      key === 'currency_format_settings'
        ? { currency: 'EUR', symbolPosition: 'before', decimalPlaces: 2, thousandsSeparator: ',', decimalSeparator: '.' }
        : null);

    renderPage();

    expect((await screen.findAllByText('€1,500.00')).length).toBeGreaterThan(0);
    vi.mocked(sqliteService.getSetting).mockResolvedValue(null);
    clearCurrencyCache();
  });

  it('does not mark the invoice sent when the email fails', async () => {
    vi.mocked(getEmailConfigurationStatus).mockResolvedValue({ canSendEmails: true, isConfigured: true } as never);
    vi.mocked(invoiceService.sendInvoiceEmail).mockResolvedValue({ success: false, message: 'refused' });
    renderPage();

    const send = await screen.findByRole('button', { name: /send/i });
    await waitFor(() => expect(send).toBeEnabled());
    fireEvent.click(send);

    await waitFor(() => expect(invoiceService.sendInvoiceEmail).toHaveBeenCalled());
    const [, init] = authenticatedFetch.mock.calls.find(c => c[1]?.method === 'PUT')!;
    expect(JSON.parse(init.body).invoiceData.status).toBe('draft');
    expect(invoiceService.markInvoiceAsSent).not.toHaveBeenCalled();
  });
});

describe('EditInvoicePage saving', () => {
  const FIGURES = [
    'amount', 'total_amount', 'tax_amount', 'shipping_amount', 'line_items', 'tax_rate_id',
    'shipping_rate_id', 'description'
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    clearCurrencyCache();
    // Saved with "No Tax", which the editor shows as no rate at all.
    mockApi({ tax_amount: 0, total_amount: 1500, tax_rate_id: '1', line_items: null, description: 'Consulting' });
  });

  const save = async (): Promise<Record<string, unknown>> => {
    fireEvent.click(await screen.findByRole('button', { name: /save/i }));
    await waitFor(() => expect(authenticatedFetch.mock.calls.some(c => c[1]?.method === 'PUT')).toBe(true));
    const [, init] = authenticatedFetch.mock.calls.find(c => c[1]?.method === 'PUT')!;
    return JSON.parse(init.body).invoiceData as Record<string, unknown>;
  };

  it('sends no figures when only the due date changed, so a locked invoice accepts it', async () => {
    renderPage();
    await screen.findByDisplayValue('INV-001');
    await screen.findByText('contact@acme.com');

    fireEvent.change(document.querySelectorAll('input[type="date"]')[1]!, { target: { value: '2026-09-30' } });
    const sent = await save();

    expect(sent.due_date).toBe('2026-09-30');
    for (const figure of FIGURES) expect(sent).not.toHaveProperty(figure);
  });

  it('sends the figures when a line changed', async () => {
    renderPage();
    await screen.findByText('contact@acme.com');

    fireEvent.change(await screen.findByDisplayValue('Consulting'), { target: { value: 'Design' } });
    const sent = await save();

    for (const figure of FIGURES) expect(sent).toHaveProperty(figure);
    expect(sent.total_amount).toBe(1500);
  });

  it.each(['sent', 'overdue'])('asks before changing what a %s invoice bills', async status => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    mockApi({ status, tax_amount: 0, total_amount: 1500 });
    renderPage();
    await screen.findByText('contact@acme.com');
    fireEvent.change(await screen.findByDisplayValue('Consulting'), { target: { value: 'Design' } });

    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    expect(confirm).toHaveBeenCalledWith(expect.stringMatching(/already been sent/i));
    await new Promise(resolve => setTimeout(resolve, 20));
    expect(authenticatedFetch.mock.calls.some(c => c[1]?.method === 'PUT')).toBe(false);

    confirm.mockReturnValue(true);
    expect((await save()).description).toBe('Design');
    confirm.mockRestore();
  });

  it('does not ask when only the due date of a sent invoice changes', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    renderPage();
    await screen.findByText('contact@acme.com');
    fireEvent.change(document.querySelectorAll('input[type="date"]')[1]!, { target: { value: '2026-09-30' } });

    await save();

    expect(confirm).not.toHaveBeenCalled();
    confirm.mockRestore();
  });

  const send = async () => {
    const button = await screen.findByRole('button', { name: /send/i });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);
    await waitFor(() => expect(invoiceService.sendInvoiceEmail).toHaveBeenCalled());
  };

  it('emails the amount of an old invoice that was never given a total', async () => {
    vi.mocked(getEmailConfigurationStatus).mockResolvedValue({ canSendEmails: true, isConfigured: true } as never);
    vi.mocked(invoiceService.sendInvoiceEmail).mockResolvedValue({ success: true, message: 'sent' });
    mockApi({ status: 'draft', tax_amount: 0, total_amount: 0 });
    renderPage();
    await screen.findByText('contact@acme.com');

    await send();

    expect(vi.mocked(invoiceService.sendInvoiceEmail).mock.calls[0]![0].amount).toBe(1500);
  });

  it('saves an undone line change after sending failed part way', async () => {
    vi.mocked(getEmailConfigurationStatus).mockResolvedValue({ canSendEmails: true, isConfigured: true } as never);
    vi.mocked(invoiceService.sendInvoiceEmail).mockRejectedValue(new Error('offline'));
    mockApi({ status: 'draft', tax_amount: 0, total_amount: 1500 });
    renderPage();
    await screen.findByText('contact@acme.com');
    fireEvent.change(await screen.findByDisplayValue('Consulting'), { target: { value: 'Design' } });
    await send();

    fireEvent.change(screen.getByDisplayValue('Design'), { target: { value: 'Consulting' } });
    const button = screen.getByRole('button', { name: /save/i });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button);

    const puts = () => authenticatedFetch.mock.calls.filter(c => c[1]?.method === 'PUT');
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(JSON.parse(puts()[1]![1].body).invoiceData.description).toBe('Consulting');
  });
});
