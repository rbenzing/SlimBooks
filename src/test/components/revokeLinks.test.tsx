/** A link sent to the wrong person can be switched off from the invoice. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const { authenticatedFetch, success, error } = vi.hoisted(() => ({
  authenticatedFetch: vi.fn(), success: vi.fn(), error: vi.fn()
}));

vi.mock('@/utils/api', () => ({ authenticatedFetch, getToken: () => 't', API_BASE: '/api' }));
vi.mock('sonner', () => ({ toast: { success, error } }));
vi.mock('@/hooks/useSettings.hook', () => ({
  useCompanySettings: () => ({ settings: { companyName: 'Acme' }, isLoading: false })
}));
vi.mock('@/hooks/useRuntimeConfig.hook', () => ({ useRuntimeConfig: () => ({ data: { features: { pdf: false } } }) }));
vi.mock('@/hooks/useInvoiceTemplate.hook', () => ({ useInvoiceTemplate: () => 'modern-blue' }));

import { InvoiceViewModal } from '@/components/invoices/InvoiceViewModal';
import type { Invoice } from '@/types';

const invoice = { id: 7, invoice_number: 'INV-7', amount: 10, status: 'sent' } as Invoice;
const press = () => {
  render(<InvoiceViewModal invoice={invoice} isOpen onClose={() => undefined} />);
  fireEvent.click(screen.getByRole('button', { name: /revoke shared links/i }));
};

beforeEach(() => {
  vi.clearAllMocks();
  authenticatedFetch.mockResolvedValue({ ok: true });
});

afterEach(() => vi.unstubAllGlobals());

describe('revoking shared links', () => {
  it('asks first, then ends the links', async () => {
    vi.stubGlobal('confirm', vi.fn(() => true));

    press();

    await waitFor(() => expect(success).toHaveBeenCalled());
    expect(authenticatedFetch).toHaveBeenCalledWith('/api/invoices/7/public-token', { method: 'DELETE' });
  });

  it('does nothing when declined', () => {
    vi.stubGlobal('confirm', vi.fn(() => false));

    press();

    expect(authenticatedFetch).not.toHaveBeenCalled();
  });

  it('says so when it fails', async () => {
    vi.stubGlobal('confirm', vi.fn(() => true));
    authenticatedFetch.mockRejectedValue(new Error('Invoice not found'));

    press();

    await waitFor(() => expect(error).toHaveBeenCalledWith(expect.stringContaining('Invoice not found')));
  });
});
