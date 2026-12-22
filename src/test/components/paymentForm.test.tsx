import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { authenticatedFetch, getSetting } = vi.hoisted(() => ({
  authenticatedFetch: vi.fn(),
  getSetting: vi.fn()
}));

vi.mock('@/utils/api', () => ({ authenticatedFetch, getToken: () => 't', API_BASE: '/api' }));
vi.mock('@/services/sqlite.svc', () => ({ sqliteService: { isReady: () => true, getSetting } }));

import { PaymentForm } from '@/components/payments/PaymentForm';
import { clearCurrencyCache } from '@/utils/formatting';

beforeEach(() => {
  vi.clearAllMocks();
  clearCurrencyCache();
  getSetting.mockResolvedValue({ currency: 'EUR', symbolPosition: 'before', decimalPlaces: 2, thousandsSeparator: ',', decimalSeparator: '.' });
  // The server has no search: it answers with every invoice it was asked for.
  authenticatedFetch.mockResolvedValue({
    ok: true,
    json: async () => ({
      success: true,
      data: { invoices: [
        { id: 1, invoice_number: 'INV-001', client_name: 'Acme', total_amount: 10, status: 'sent' },
        { id: 2, invoice_number: 'INV-002', client_name: null, total_amount: 20, status: 'sent' }
      ] }
    })
  });
});

describe('PaymentForm invoice picker', () => {
  it('filters the loaded invoices itself and shows the configured currency', async () => {
    render(
      <MemoryRouter>
        <PaymentForm onSave={() => {}} onCancel={() => {}} />
      </MemoryRouter>
    );

    fireEvent.click(screen.getByText(/link to an invoice/i));
    expect(await screen.findByText('€10.00')).toBeInTheDocument();

    fireEvent.change(screen.getByPlaceholderText('Search invoices...'), { target: { value: 'acme' } });

    expect(screen.getByText('INV-001')).toBeInTheDocument();
    expect(screen.queryByText('INV-002')).not.toBeInTheDocument();
    await new Promise(resolve => setTimeout(resolve, 400));
    expect(authenticatedFetch.mock.calls.map(c => c[0])).toEqual(['/api/invoices']);
  });
});
