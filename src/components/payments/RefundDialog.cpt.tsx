import React, { useState } from 'react';
import { toast } from 'sonner';
import Modal from '@/components/ui/modal.cpt';
import { authenticatedFetch } from '@/utils/api';
import { themeClasses, getButtonClasses } from '@/utils/themeUtils.util';
import { toCalendarDay } from '@/utils/data/period.util';
import type { Payment } from '@/types';

/**
 * Money going back to the client. The payment keeps the day it arrived, and the
 * refund counts on the day entered here.
 */
export const RefundDialog: React.FC<{
  payment: Payment;
  onClose: () => void;
  onRefunded: () => void;
}> = ({ payment, onClose, onRefunded }) => {
  const [amount, setAmount] = useState(String(payment.amount));
  const [date, setDate] = useState(() => toCalendarDay(new Date()));
  const [saving, setSaving] = useState(false);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setSaving(true);
    try {
      await authenticatedFetch(`/api/payments/${payment.id}/refund`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ amount: Number(amount), date })
      });
      toast.success('Refund recorded');
      onRefunded();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to record the refund');
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal open onClose={onClose} title={`Refund ${payment.client_name}`}>
      <form onSubmit={submit} className="space-y-4">
        <div>
          <label htmlFor="refundAmount" className={themeClasses.label}>Amount to refund</label>
          <input
            id="refundAmount"
            type="number"
            step="any"
            max={payment.amount}
            required
            value={amount}
            onChange={event => setAmount(event.target.value)}
            className={themeClasses.input}
          />
        </div>
        <div>
          <label htmlFor="refundDate" className={themeClasses.label}>Paid back on</label>
          <input
            id="refundDate"
            type="date"
            min={payment.date}
            required
            value={date}
            onChange={event => setDate(event.target.value)}
            className={themeClasses.input}
          />
        </div>
        <button type="submit" disabled={saving} className={getButtonClasses('primary')}>
          {saving ? 'Saving...' : 'Record refund'}
        </button>
      </form>
    </Modal>
  );
};
