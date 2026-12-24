/**
 * Mark-as-paid flow and error surfacing tests.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

const { authenticatedFetch } = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));
const { toastError, toastSuccess, toastWarning, toastInfo } = vi.hoisted(() => ({
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastWarning: vi.fn(),
  toastInfo: vi.fn()
}));

vi.mock('@/utils/api', () => ({ authenticatedFetch }));
vi.mock('sonner', () => ({
  toast: { error: toastError, success: toastSuccess, warning: toastWarning, info: toastInfo }
}));

import { markInvoicePaid } from '@/utils/payment.util';
import { handleError } from '@/utils/errorHandling.util';
import type { Invoice } from '@/types';

const invoice = {
  id: 2,
  invoice_number: 'INV-002',
  client_name: 'Tech Solutions LLC',
  total_amount: 2700
} as Invoice;

const ok = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;

const bodyOf = (call: unknown[]) => JSON.parse((call[1] as RequestInit).body as string);

beforeEach(() => {
  vi.clearAllMocks();
  authenticatedFetch.mockResolvedValue(ok({ success: true }));
});

describe('markInvoicePaid', () => {
  it('asks the server once, which books whatever is still owed', async () => {
    await expect(markInvoicePaid(invoice)).resolves.toBe(true);

    expect(authenticatedFetch).toHaveBeenCalledTimes(1);
    expect(authenticatedFetch.mock.calls[0][0]).toBe('/api/invoices/2/status');
    expect(bodyOf(authenticatedFetch.mock.calls[0])).toEqual({ status: 'paid', date: new Date().toLocaleDateString('en-CA') });
    expect(toastSuccess).toHaveBeenCalled();
  });

  it('reports a refusal', async () => {
    authenticatedFetch.mockResolvedValue(ok({ success: false, error: 'cancelled' }));

    await expect(markInvoicePaid(invoice)).resolves.toBe(false);
    expect(toastError).toHaveBeenCalled();
    expect(toastSuccess).not.toHaveBeenCalled();
  });

  it('reports a failed request', async () => {
    authenticatedFetch.mockRejectedValue(new Error('offline'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(markInvoicePaid(invoice)).resolves.toBe(false);
    expect(toastError).toHaveBeenCalled();
  });
});

describe('handleError', () => {
  it('returns the underlying message and shows it', () => {
    expect(handleError(new Error('boom'))).toBe('boom');
    expect(toastError).toHaveBeenCalledWith('boom');
  });

  it('prefers a user-facing message for the toast but still returns the technical one', () => {
    expect(handleError(new Error('ECONNREFUSED'), { userMessage: 'Cannot reach the server' }))
      .toBe('ECONNREFUSED');
    expect(toastError).toHaveBeenCalledWith('Cannot reach the server');
  });

  it('describes a non-Error throw', () => {
    expect(handleError('just a string')).toBe('An unknown error occurred');
  });

  it('routes each severity to the matching toast', () => {
    handleError(new Error('a'), { severity: 'warning' });
    expect(toastWarning).toHaveBeenCalledWith('a');

    handleError(new Error('b'), { severity: 'info' });
    expect(toastInfo).toHaveBeenCalledWith('b');

    handleError(new Error('c'), { severity: 'critical' });
    expect(toastError).toHaveBeenCalledWith('c');
  });

  it('can stay silent in the console', () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    handleError(new Error('quiet'), { logToConsole: false });
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
  });
});
