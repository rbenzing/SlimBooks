/**
 * How an invoice is sent from the browser, and how the send is recorded. What
 * the message says is the server's, in server/controllers/emailRelay.test.ts.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { authenticatedFetch, sendInvoice, getSetting } = vi.hoisted(() => ({
  authenticatedFetch: vi.fn(),
  sendInvoice: vi.fn(),
  getSetting: vi.fn()
}));

vi.mock('@/utils/api', () => ({ authenticatedFetch, getToken: () => 't', API_BASE: '/api' }));
vi.mock('@/services/email.svc', () => ({ EmailService: { getInstance: () => ({ sendInvoice }) } }));
vi.mock('@/services/sqlite.svc', () => ({ sqliteService: { isReady: () => true, getSetting } }));

import { invoiceService } from '@/services/invoices.svc';
import type { InvoiceEmailData } from '@/types';

const invoice: InvoiceEmailData = {
  id: 1,
  invoice_number: 'INV-1',
  client_name: 'Ada',
  client_email: 'c@example.com',
  amount: 1234.5,
  due_date: '2026-03-01',
  status: 'sent'
};

beforeEach(() => {
  vi.clearAllMocks();
  sendInvoice.mockResolvedValue({ success: true, message: 'sent' });
  getSetting.mockResolvedValue(null);
});

describe.each([
  ['sendInvoiceEmail', 'invoice'],
  ['sendInvoiceReminder', 'reminder']
] as const)('%s', (method, kind) => {
  it('asks the server for that kind of email about this invoice', async () => {
    await expect(invoiceService[method](invoice)).resolves.toMatchObject({ success: true });

    expect(sendInvoice).toHaveBeenCalledWith(1, kind);
  });
});

describe('a draft dated in a closed year', () => {
  it('is not emailed, since it could not then be marked as sent', async () => {
    getSetting.mockImplementation(async (key: string) =>
      key === 'company_settings' ? { companyName: 'Co', email: 'a@b.co', booksClosedThrough: '2025-12-31' } : null);
    authenticatedFetch.mockResolvedValue({ json: async () => ({ success: true, data: { status: 'draft', issue_date: '2025-06-01' } }) });

    const result = await invoiceService.sendInvoiceEmail(invoice);

    expect(result).toEqual({ success: false, message: expect.stringMatching(/books are closed through 2025-12-31/) });
    expect(sendInvoice).not.toHaveBeenCalled();
  });
});

describe('markInvoiceAsSent', () => {
  it('uses the endpoint that stamps the send time on the server', async () => {
    authenticatedFetch.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });

    await expect(invoiceService.markInvoiceAsSent(7)).resolves.toMatchObject({ success: true });

    expect(authenticatedFetch).toHaveBeenCalledWith(
      '/api/invoices/7/sent', expect.objectContaining({ method: 'PATCH' }));
  });
});

describe('sendScheduledInvoice', () => {
  it('sends the invoice it was asked for', async () => {
    authenticatedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, data: { ...invoice, amount: 100, total_amount: 110 } })
    });

    await invoiceService.sendScheduledInvoice(1);

    expect(sendInvoice).toHaveBeenCalledWith(1, 'invoice');
  });
});

