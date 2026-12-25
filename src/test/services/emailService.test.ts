/**
 * EmailService (client) tests.
 *
 * SMTP now lives on the server, so this service is a client over /api/email and
 * what is worth testing is the contract with it: that a refused connection
 * comes back as an answer rather than an exception, and that nothing about a
 * message but the invoice it is for is chosen here.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const { authenticatedFetch } = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));
vi.mock('@/utils/api', () => ({ authenticatedFetch }));

import { EmailService } from '@/services/email.svc';

/** Answers as the API does, with the standard envelope. */
const answers = (body: unknown, ok = true) => {
  authenticatedFetch.mockResolvedValue({
    ok,
    json: async () => body
  });
};

const lastCall = () => authenticatedFetch.mock.calls[authenticatedFetch.mock.calls.length - 1];
const lastBody = () => JSON.parse(String((lastCall()[1] as RequestInit).body));

let email: EmailService;

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  email = EmailService.getInstance();
  answers({ success: true, data: { success: true, message: 'ok' } });
});

afterEach(() => vi.restoreAllMocks());

describe('getStatus', () => {
  it('reports what the server resolved', async () => {
    answers({
      success: true,
      data: {
        isEnabled: true, configured: true, missingFields: [], canSendEmails: true,
        host: 'smtp.example.com', port: 587, security: 'tls',
        user: 'billing@example.com', fromEmail: 'billing@example.com', fromName: 'Slimbooks'
      }
    });

    const status = await email.getStatus();

    expect(status.canSendEmails).toBe(true);
    expect(status.host).toBe('smtp.example.com');
    expect(lastCall()[0]).toBe('/api/email/status');
  });

  it('names the fields that are still missing', async () => {
    answers({
      success: true,
      data: {
        isEnabled: false, configured: false, missingFields: ['Password', 'From Email'],
        canSendEmails: false, host: 'smtp.example.com', port: 587, security: 'tls',
        user: '', fromEmail: '', fromName: ''
      }
    });

    await expect(email.getStatus()).resolves.toMatchObject({
      missingFields: ['Password', 'From Email']
    });
  });
});

describe('testConnection', () => {
  it('asks the server to open a real connection', async () => {
    await email.testConnection();

    expect(lastCall()[0]).toBe('/api/email/test-connection');
    expect((lastCall()[1] as RequestInit).method).toBe('POST');
  });

  it('passes a refused connection back as an answer, not an exception', async () => {
    // The settings screen has to be able to show why it failed.
    answers({ success: true, data: { success: false, message: 'Invalid login: 535 authentication failed' } });

    await expect(email.testConnection()).resolves.toEqual({
      success: false,
      message: 'Invalid login: 535 authentication failed'
    });
  });

  it('reports a request failure rather than throwing', async () => {
    answers({ success: false, error: 'Email is not configured - missing: Password' }, false);

    await expect(email.testConnection()).resolves.toMatchObject({
      success: false,
      message: /missing: Password/ as unknown as string
    });
  });

  it('survives a rejected request', async () => {
    authenticatedFetch.mockRejectedValue(new Error('offline'));

    await expect(email.testConnection()).resolves.toMatchObject({ success: false });
  });
});

describe('sendInvoice', () => {
  it('names the invoice and nothing else, so the server writes the message', async () => {
    await email.sendInvoice(7, 'reminder');

    expect(lastCall()[0]).toBe('/api/email/send');
    expect(lastBody()).toEqual({ invoiceId: 7, kind: 'reminder' });
  });

  it('reports a rejection rather than throwing', async () => {
    answers({ success: false, error: 'Email sending is switched off' }, false);

    await expect(email.sendInvoice(7, 'invoice')).resolves.toEqual({
      success: false,
      message: 'Email sending is switched off'
    });
  });
});

describe('sendTestEmail', () => {
  it('asks the server to send to the configured sender', async () => {
    await email.sendTestEmail();

    expect(lastCall()[0]).toBe('/api/email/test');
  });
});

describe('the singleton', () => {
  it('shares one service across the app', () => {
    expect(EmailService.getInstance()).toBe(EmailService.getInstance());
  });
});

