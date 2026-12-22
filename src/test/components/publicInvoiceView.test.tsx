/** The signed-out client must see who is billing them. */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('@/hooks/useRuntimeConfig.hook', () => ({ useRuntimeConfig: () => ({ data: undefined }) }));
// Signed out, the settings endpoint refuses and only the defaults remain.
vi.mock('@/hooks/useSettings.hook', () => ({
  useCompanySettings: () => ({ settings: { companyName: 'Default Co' }, isLoading: false })
}));

import { PublicInvoiceView } from '@/components/PublicInvoiceView';

describe('PublicInvoiceView', () => {
  it('names the billing company from the invoice payload', async () => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          invoice_number: 'INV-1', client_name: 'Client Co', status: 'sent', due_date: '2026-07-01',
          amount: 10, total_amount: 10,
          companySettings: { companyName: 'Billing Co', address: '1 High St' }
        }
      })
    });

    render(
      <MemoryRouter initialEntries={['/invoice/1?token=t']}>
        <Routes><Route path="/invoice/:id" element={<PublicInvoiceView />} /></Routes>
      </MemoryRouter>
    );

    expect(await screen.findByRole('heading', { name: 'Billing Co' })).toBeInTheDocument();
    expect(screen.getByText('From Billing Co')).toBeInTheDocument();
    expect(screen.queryByText('Default Co')).not.toBeInTheDocument();
  });

  it.each([
    ['no line items', undefined],
    ['an empty list', '[]'],
    ['unreadable line items', '{']
  ])('adds tax and shipping once when an invoice has %s', async (_case, line_items) => {
    global.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        success: true,
        data: {
          invoice_number: 'INV-2', client_name: 'Client Co', status: 'sent', due_date: '2026-07-01',
          description: 'Work', line_items,
          amount: 100, tax_amount: 10, shipping_amount: 5, total_amount: 115
        }
      })
    });

    render(
      <MemoryRouter initialEntries={['/invoice/2?token=t']}>
        <Routes><Route path="/invoice/:id" element={<PublicInvoiceView />} /></Routes>
      </MemoryRouter>
    );

    // Long waits: the first render of a full run can take over a second.
    const total = await screen.findByText('Total:', {}, { timeout: 5000 });
    await waitFor(() => expect(total.parentElement).toHaveTextContent('$115.00'), { timeout: 5000 });
    expect(screen.getByText('Subtotal:').parentElement).toHaveTextContent('$100.00');
  });
});
