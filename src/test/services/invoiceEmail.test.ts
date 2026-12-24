/**
 * What the client actually receives, and how the send is recorded.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { authenticatedFetch, sendEmail, getSetting } = vi.hoisted(() => ({
  authenticatedFetch: vi.fn(),
  sendEmail: vi.fn(),
  getSetting: vi.fn()
}));

vi.mock('@/utils/api', () => ({ authenticatedFetch, getToken: () => 't', API_BASE: '/api' }));
vi.mock('@/services/email.svc', () => ({ EmailService: { getInstance: () => ({ sendEmail }) } }));
vi.mock('@/services/sqlite.svc', () => ({ sqliteService: { isReady: () => true, getSetting } }));
vi.mock('@/services/pdf.svc', () => ({
  pdfService: { generatePublicInvoiceToken: vi.fn().mockResolvedValue('tok') }
}));

import { invoiceService } from '@/services/invoices.svc';
import { clearCurrencyCache } from '@/utils/formatting';
import type { InvoiceEmailData } from '@/types';
import type * as EmailModule from '@/services/email.svc';

const evil = '<img src=x onerror="a()">&';

const invoice: InvoiceEmailData = {
  id: 1,
  invoice_number: `INV-${evil}`,
  client_name: evil,
  client_email: 'c@example.com',
  amount: 1234.5,
  due_date: '2026-03-01',
  status: 'sent',
  notes: evil
};

beforeEach(() => {
  vi.clearAllMocks();
  clearCurrencyCache();
  sendEmail.mockResolvedValue({ success: true, message: 'sent' });
  getSetting.mockImplementation(async (key: string) =>
    key === 'company_settings'
      ? { companyName: evil, email: evil, phone: evil, address: evil, city: '', state: '', zipCode: '' }
      : { currency: 'EUR', symbolPosition: 'after', decimalPlaces: 2, thousandsSeparator: '.', decimalSeparator: ',' });
});

describe.each(['sendInvoiceEmail', 'sendInvoiceReminder'] as const)('%s', method => {
  it('writes the amount in the configured currency', async () => {
    await invoiceService[method](invoice);

    const [, , html, text] = sendEmail.mock.calls[0]!;
    expect(html).toContain('1.234,50€');
    expect(text).toContain('1.234,50€');
    expect(html + text).not.toContain('$');
  });

  it('escapes every user value in the HTML and leaves the plain text alone', async () => {
    await invoiceService[method](invoice);

    const [, subject, html, text] = sendEmail.mock.calls[0]!;
    expect(html).not.toContain('<img');
    expect(html).toContain('&#60;img');
    expect(text).toContain(evil);
    expect(subject).toContain(evil);
  });
});

describe('a draft dated in a closed year', () => {
  it('is not emailed, since it could not then be marked as sent', async () => {
    getSetting.mockImplementation(async (key: string) =>
      key === 'company_settings' ? { companyName: 'Co', email: 'a@b.co', booksClosedThrough: '2025-12-31' } : null);
    authenticatedFetch.mockResolvedValue({ json: async () => ({ success: true, data: { status: 'draft', issue_date: '2025-06-01' } }) });

    const result = await invoiceService.sendInvoiceEmail(invoice);

    expect(result).toEqual({ success: false, message: expect.stringMatching(/books are closed through 2025-12-31/) });
    expect(sendEmail).not.toHaveBeenCalled();
  });
});

describe('reminder wording', () => {
  it('does not call an invoice overdue on the day it is due', async () => {
    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;

    await invoiceService.sendInvoiceReminder({ ...invoice, due_date: today });

    expect(sendEmail.mock.calls[0]![3]).toContain('Status: Due Soon');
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
  it('bills the total, not the subtotal', async () => {
    authenticatedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ success: true, data: { ...invoice, amount: 100, total_amount: 110 } })
    });

    await invoiceService.sendScheduledInvoice(1);

    expect(sendEmail.mock.calls[0]![3]).toContain('110,00€');
  });
});

describe('welcome email', () => {
  it('escapes the user name in the HTML only', async () => {
    const { EmailService } = await vi.importActual<typeof EmailModule>('@/services/email.svc');
    authenticatedFetch.mockResolvedValue({ ok: true, json: async () => ({ success: true, data: {} }) });

    await EmailService.getInstance().sendWelcomeEmail('c@example.com', evil);

    const body = JSON.parse(authenticatedFetch.mock.calls[0]![1].body);
    expect(body.html).not.toContain('<img');
    expect(body.html).toContain('&#60;img');
    expect(body.text).toContain(evil);
  });
});
