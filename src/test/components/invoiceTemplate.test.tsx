/** The invoice template and date format chosen by the owner, as the client sees them. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('@/hooks/useRuntimeConfig.hook', () => ({ useRuntimeConfig: () => ({ data: undefined }) }));
vi.mock('@/hooks/useSettings.hook', () => ({
  useCompanySettings: () => ({ settings: company.current, isLoading: false })
}));
const company = vi.hoisted(() => ({
  current: { companyName: 'Billing Co', address: '1 High St', city: 'Leeds', state: '', zipCode: 'LS1' } as Record<string, string>
}));

vi.mock('@/services/sqlite.svc', () => ({
  sqliteService: { isReady: () => true, getSetting: vi.fn(async () => 'professional-gray') }
}));

import { PublicInvoiceView } from '@/components/PublicInvoiceView';
import { InvoiceViewModal } from '@/components/invoices/InvoiceViewModal';
import { CompanyHeader } from '@/components/invoices/CompanyHeader';
import { clearDateTimeCache } from '@/utils/formatting';
import type { Invoice } from '@/types';

const invoice = {
  id: 1, invoice_number: 'INV-1', client_name: 'Client Co', status: 'sent',
  issue_date: '2026-03-09', due_date: '2026-03-23', amount: 10, total_amount: 10
};

const open = (extra: Record<string, unknown>) => {
  global.fetch = vi.fn().mockResolvedValue({
    ok: true,
    json: async () => ({ success: true, data: { ...invoice, companySettings: { companyName: 'Billing Co' }, ...extra } })
  });
  render(
    <MemoryRouter initialEntries={['/invoice/1?token=t']}>
      <Routes><Route path="/invoice/:id" element={<PublicInvoiceView />} /></Routes>
    </MemoryRouter>
  );
};

const banner = () => screen.getByRole('heading', { name: 'INVOICE' }).closest('.rounded-t-lg');

beforeEach(clearDateTimeCache);

describe('the public invoice page', () => {
  it('wears the chosen template', async () => {
    open({ invoiceTemplate: 'classic-white' });

    await screen.findByText('Total:', {}, { timeout: 5000 });
    expect(banner()).toHaveClass('bg-gray-100');
  });

  it("shows dates in the owner's format, not the visitor's", async () => {
    open({ dateTimeSettings: { dateFormat: 'DD/MM/YYYY', timeFormat: '24-hour' } });

    expect(await screen.findByText('09/03/2026', {}, { timeout: 5000 })).toBeInTheDocument();
  });
});

describe('the invoice preview', () => {
  it('wears the template saved in settings', async () => {
    render(<InvoiceViewModal invoice={invoice as unknown as Invoice} isOpen onClose={() => {}} />);

    await waitFor(() => expect(screen.getByRole('heading', { name: 'INVOICE' }).closest('.rounded-t-lg'))
      .toHaveClass('from-slate-700'));
  });
});

describe('the preview header', () => {
  it('has no upload box or stray comma for a company with only a name', async () => {
    company.current = { companyName: 'Billing Co' };

    render(<InvoiceViewModal invoice={invoice as unknown as Invoice} isOpen onClose={() => {}} />);

    const header = (await screen.findByRole('heading', { name: 'Billing Co' })).parentElement!;
    expect(header).toHaveTextContent(/^Billing Co$/);
    expect(header.previousElementSibling).toBeNull();
  });
});

describe('CompanyHeader', () => {
  beforeEach(() => {
    company.current = { companyName: 'Billing Co', address: '1 High St', city: 'Leeds', state: '', zipCode: 'LS1' };
  });

  it('leaves no upload box where nothing can be uploaded and no stray comma', () => {
    const { container } = render(<CompanyHeader companyLogo="" companySettings={{ companyName: 'Billing Co' } as never} />);

    expect(container.querySelector('.border-dashed')).toBeNull();
    expect(container).toHaveTextContent(/^Billing Co$/);
  });

  it('keeps the upload box where a logo can be chosen', () => {
    const { container } = render(<CompanyHeader companyLogo="" onLogoUpload={() => {}} />);

    expect(container.querySelector('input[type="file"]')).not.toBeNull();
    expect(container).toHaveTextContent('Leeds, LS1');
  });
});
