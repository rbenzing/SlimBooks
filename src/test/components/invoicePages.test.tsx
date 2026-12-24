/**
 * Create-invoice screens: rates come from the server, money follows the
 * currency setting, and saving a new invoice must not leave a form that can
 * create it a second time.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const { authenticatedFetch, getSetting, sendInvoiceEmail, markInvoiceAsSent, updateEmailStatus } = vi.hoisted(() => ({
  authenticatedFetch: vi.fn(),
  getSetting: vi.fn(),
  sendInvoiceEmail: vi.fn(),
  markInvoiceAsSent: vi.fn(),
  updateEmailStatus: vi.fn()
}));

vi.mock('@/utils/api', () => ({ authenticatedFetch, getToken: () => 't', API_BASE: '/api' }));
vi.mock('@/services/sqlite.svc', () => ({ sqliteService: { isReady: () => true, getSetting } }));
vi.mock('@/utils/emailConfig.util', () => ({
  getEmailConfigurationStatus: vi.fn().mockResolvedValue({ isConfigured: true, isEnabled: true, canSendEmails: true })
}));
vi.mock('@/services/pdf.svc', () => ({ pdfService: {} }));
vi.mock('@/services/invoices.svc', () => ({
  invoiceService: {
    generateTemporaryInvoiceNumber: vi.fn().mockResolvedValue('INV-PREVIEW'),
    generateInvoiceNumber: vi.fn().mockResolvedValue('INV-REAL'),
    sendInvoiceEmail,
    markInvoiceAsSent,
    updateEmailStatus
  }
}));
vi.mock('@/hooks/useRuntimeConfig.hook', () => ({ useRuntimeConfig: () => ({ data: undefined }) }));
vi.mock('@/components/invoices/CompanyHeader', () => ({ CompanyHeader: () => null }));
vi.mock('@/components/invoices/ClientSelector', () => ({
  ClientSelector: ({ onClientSelect }: { onClientSelect: (c: unknown) => void }) => (
    <button onClick={() => onClientSelect({ id: 1, name: 'Acme', email: 'a@acme.com' })}>pick client</button>
  )
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

import { CreateInvoicePage } from '@/components/invoices/CreateInvoicePage';
import { CreateRecurringInvoicePage } from '@/components/invoices/CreateRecurringInvoicePage';
import { clearCurrencyCache } from '@/utils/formatting';
import { toCalendarDay } from '@/utils/data';

const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

beforeEach(() => {
  vi.clearAllMocks();
  clearCurrencyCache();
  getSetting.mockImplementation(async (key: string) => ({
    tax_rates: [{ id: 't1', name: 'Sales Tax', rate: 10, isDefault: true }],
    shipping_rates: [{ id: 's1', name: 'Courier', amount: 5, isDefault: true }],
    currency_format_settings: { currency: 'EUR', symbolPosition: 'before', decimalPlaces: 2, thousandsSeparator: ',', decimalSeparator: '.' }
  } as Record<string, unknown>)[key] ?? null);
  authenticatedFetch.mockImplementation(async (url: string) =>
    url === '/api/clients' ? json({ success: true, data: [] }) : json({ success: true, data: { id: 42 } }));
  sendInvoiceEmail.mockResolvedValue({ success: true, message: 'ok' });
});

afterEach(() => vi.useRealTimers());

const renderCreate = () => render(
  <MemoryRouter initialEntries={['/invoices/create']}>
    <Routes>
      <Route path="/invoices/create" element={<CreateInvoicePage onBack={() => {}} />} />
      <Route path="/invoices/edit/:id" element={<div>editing saved invoice</div>} />
      <Route path="/invoices" element={<div>list</div>} />
    </Routes>
  </MemoryRouter>
);

const fillForm = async () => {
  fireEvent.click(screen.getByText('pick client'));
  fireEvent.change(screen.getByPlaceholderText(/enter description/i), { target: { value: 'Work' } });
  const [, unitPrice] = screen.getAllByRole('spinbutton');
  fireEvent.change(unitPrice!, { target: { value: '100' } });
  await screen.findByText(/Sales Tax \(10%\)/);
};

const postedInvoice = () => {
  const call = authenticatedFetch.mock.calls.find(
    c => c[0] === '/api/invoices' && (c[1] as RequestInit).method === 'POST')!;
  return JSON.parse((call[1] as RequestInit).body as string).invoiceData;
};

describe('CreateInvoicePage', () => {
  it('offers the tax and shipping rates saved on the server', async () => {
    renderCreate();

    expect(await screen.findByText(/Sales Tax \(10%\)/)).toBeInTheDocument();
    expect(screen.getAllByText(/Courier/).length).toBeGreaterThan(0);
  });

  it('shows amounts in the configured currency', async () => {
    renderCreate();
    await fillForm();

    expect(await screen.findByText('€115.00')).toBeInTheDocument();
    expect(screen.queryByText(/\$/)).not.toBeInTheDocument();
  });

  it('moves to the saved invoice so a second save cannot duplicate it', async () => {
    renderCreate();
    await fillForm();
    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    expect(await screen.findByText('editing saved invoice')).toBeInTheDocument();
  });

  it('cannot be saved or sent again while the first save is in flight', async () => {
    authenticatedFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return new Promise<Response>(() => {});
      return json({ success: true, data: [] });
    });
    renderCreate();
    await fillForm();
    await waitFor(() => expect(screen.getByRole('button', { name: /send invoice/i })).toBeEnabled());

    fireEvent.click(screen.getByRole('button', { name: /save invoice/i }));
    fireEvent.click(screen.getByRole('button', { name: /saving/i }));
    fireEvent.click(screen.getByRole('button', { name: /send invoice/i }));

    await act(async () => {});
    expect(authenticatedFetch.mock.calls.filter(c => (c[1] as RequestInit | undefined)?.method === 'POST')).toHaveLength(1);
  });

  it('moves to the saved invoice when sending it fails, so a retry cannot create another', async () => {
    updateEmailStatus.mockRejectedValueOnce(new Error('offline'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    renderCreate();
    await fillForm();
    await waitFor(() => expect(screen.getByRole('button', { name: /send invoice/i })).toBeEnabled());

    fireEvent.click(screen.getByRole('button', { name: /send invoice/i }));

    expect(await screen.findByText('editing saved invoice')).toBeInTheDocument();
  });

  it('stays a draft until the email has gone, and quotes the real number', async () => {
    renderCreate();
    await fillForm();
    await waitFor(() => expect(screen.getByRole('button', { name: /send/i })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: /send/i }));

    await waitFor(() => expect(markInvoiceAsSent).toHaveBeenCalledWith(42));
    expect(postedInvoice()).toMatchObject({ status: 'draft', email_status: 'not_sent' });
    expect(sendInvoiceEmail.mock.calls[0]![0]).toMatchObject({ invoice_number: 'INV-REAL', amount: 115 });
  });

  it('dates the invoice with the local day, not the UTC one', async () => {
    // 22:00 in New York is already tomorrow in UTC.
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 0, 15, 22, 0, 0));
    renderCreate();
    await fillForm();
    fireEvent.click(screen.getByRole('button', { name: /save/i }));

    await screen.findByText('editing saved invoice');
    expect(toCalendarDay(new Date())).toBe('2026-01-15');
    expect(postedInvoice()).toMatchObject({ issue_date: '2026-01-15', due_date: '2026-01-15' });
  });
});

describe('CreateRecurringInvoicePage', () => {
  it('creates one template however often Save is clicked', async () => {
    authenticatedFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return new Promise<Response>(() => {});
      return json({ success: true, data: [] });
    });
    render(
      <MemoryRouter>
        <CreateRecurringInvoicePage onBack={() => {}} />
      </MemoryRouter>
    );
    fireEvent.change(await screen.findByPlaceholderText(/template name/i), { target: { value: 'Retainer' } });
    await fillForm();
    const button = screen.getByRole('button', { name: /save template/i });
    await waitFor(() => expect(button).toBeEnabled());

    fireEvent.click(button);
    fireEvent.click(button);

    await act(async () => {});
    expect(authenticatedFetch.mock.calls.filter(c => (c[1] as RequestInit | undefined)?.method === 'POST')).toHaveLength(1);
  });

  it('offers the tax and shipping rates saved on the server', async () => {
    render(
      <MemoryRouter>
        <CreateRecurringInvoicePage onBack={() => {}} />
      </MemoryRouter>
    );

    expect(await screen.findByText(/Sales Tax \(10%\)/)).toBeInTheDocument();
    expect(screen.getAllByText(/Courier/).length).toBeGreaterThan(0);
  });
});
