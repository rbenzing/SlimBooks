/**
 * Refunding part of a payment from the Payments screen.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Payment } from '@/types';

const { authenticatedFetch, toast } = vi.hoisted(() => ({
  authenticatedFetch: vi.fn(),
  toast: { success: vi.fn(), error: vi.fn() }
}));
vi.mock('@/utils/api', () => ({ authenticatedFetch }));
vi.mock('sonner', () => ({ toast }));

import { RefundDialog } from '@/components/payments/RefundDialog.cpt';
import { PaymentsList } from '@/components/payments/PaymentsList';

const payment = (over: Partial<Payment> = {}) => ({
  id: 5, date: '2025-03-05', client_name: 'Acme', amount: 1000, method: 'check', status: 'received', ...over
}) as Payment;

beforeEach(() => {
  vi.clearAllMocks();
  HTMLDialogElement.prototype.showModal ??= function showModal(this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function close(this: HTMLDialogElement) { this.open = false; };
});

describe('RefundDialog', () => {
  const open = () => {
    const onRefunded = vi.fn();
    render(<RefundDialog payment={payment()} onClose={vi.fn()} onRefunded={onRefunded} />);
    return onRefunded;
  };

  it('offers the whole amount, dated today where the user is', () => {
    open();

    expect((screen.getByLabelText(/amount/i) as HTMLInputElement).value).toBe('1000');
    expect((screen.getByLabelText(/paid back on/i) as HTMLInputElement).value)
      .toBe(new Date().toLocaleDateString('en-CA'));
  });

  it('sends the amount and day entered', async () => {
    authenticatedFetch.mockResolvedValue({ ok: true, json: async () => ({ success: true }) });
    const onRefunded = open();

    fireEvent.change(screen.getByLabelText(/amount/i), { target: { value: '200' } });
    fireEvent.change(screen.getByLabelText(/paid back on/i), { target: { value: '2026-02-01' } });
    fireEvent.click(screen.getByRole('button', { name: /record refund/i }));

    await waitFor(() => expect(onRefunded).toHaveBeenCalled());
    const [url, options] = authenticatedFetch.mock.calls[0] as [string, { body: string }];
    expect(url).toBe('/api/payments/5/refund');
    expect(JSON.parse(options.body)).toEqual({ amount: 200, date: '2026-02-01' });
  });

  it('says why a refund was refused', async () => {
    authenticatedFetch.mockRejectedValue(new Error('The books are closed through 2025-12-31'));
    const onRefunded = open();

    fireEvent.click(screen.getByRole('button', { name: /record refund/i }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('The books are closed through 2025-12-31'));
    expect(onRefunded).not.toHaveBeenCalled();
  });
});

describe('PaymentsList refunds', () => {
  it('offers a refund only for money that was received', () => {
    const onRefundPayment = vi.fn();
    render(
      <PaymentsList
        payments={[payment(), payment({ id: 6, status: 'pending' })]}
        onEditPayment={vi.fn()}
        onDeletePayment={vi.fn()}
        onViewPayment={vi.fn()}
        onRefundPayment={onRefundPayment}
      />
    );

    const buttons = screen.getAllByTitle('Refund payment');
    expect(buttons).toHaveLength(1);
    fireEvent.click(buttons[0]!);
    expect(onRefundPayment).toHaveBeenCalledWith(expect.objectContaining({ id: 5 }));
  });
});
