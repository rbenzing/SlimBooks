/** Money is dated by the user's own day, and can be marked as not a sale. */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Invoice, Payment } from '@/types';

const { authenticatedFetch } = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));
vi.mock('@/utils/api', () => ({ authenticatedFetch }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/hooks/useFormNavigation', () => ({
  useFormNavigation: () => ({ confirmNavigation: vi.fn(), NavigationGuard: () => null })
}));
vi.mock('@/components/ui/FormattedCurrency', () => ({
  useCurrency: () => ({ symbol: '$' }),
  FormattedCurrency: () => null
}));

import { markInvoicePaid } from '@/utils/payment.util';
import { PaymentForm } from '@/components/payments/PaymentForm';

const today = () => new Date().toLocaleDateString('en-CA');
const body = () => JSON.parse((authenticatedFetch.mock.calls[0] as [string, { body: string }])[1].body) as
  Record<string, unknown>;

beforeEach(() => {
  vi.clearAllMocks();
  authenticatedFetch.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
});

describe('marking an invoice paid', () => {
  it('says which day it is where the user is', async () => {
    await markInvoicePaid({ id: 3, invoice_number: 'INV-3' } as Invoice);

    expect(body()).toEqual({ status: 'paid', date: today() });
  });
});

describe('the payment form', () => {
  const save = async (payment: Partial<Payment>, change: () => void) => {
    const onSave = vi.fn();
    render(<PaymentForm payment={{ id: 1, date: '2026-01-05', client_name: 'A', amount: 10, method: 'cash',
      status: 'received', ...payment } as Payment} onSave={onSave} onCancel={vi.fn()} />);
    change();
    fireEvent.submit(document.querySelector('form')!);
    await waitFor(() => expect(onSave).toHaveBeenCalled());
    return onSave.mock.calls[0]![0] as Record<string, unknown>;
  };

  it('dates a refund with the local day when none is typed', async () => {
    const sent = await save({}, () => {
      fireEvent.change(screen.getByDisplayValue('Received'), { target: { value: 'refunded' } });
    });

    expect(sent).toMatchObject({ status: 'refunded', refunded_date: today() });
  });

  it('lets money with no invoice be marked as not a sale', async () => {
    const sent = await save({}, () => fireEvent.click(screen.getByLabelText(/not a sale/i)));

    expect(sent.not_income).toBe(true);
  });

  it('does not offer that for money against an invoice', () => {
    render(<PaymentForm payment={{ id: 1, invoice_id: 4, date: '2026-01-05', client_name: 'A', amount: 10,
      method: 'cash', status: 'received' } as Payment} onSave={vi.fn()} onCancel={vi.fn()} />);

    expect(screen.queryByLabelText(/not a sale/i)).toBeNull();
  });
});
