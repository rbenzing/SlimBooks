/** The signed-out client must see who is billing them. */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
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
});
