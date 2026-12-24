// Utility functions for payment-related operations
import { toast } from 'sonner';
import { authenticatedFetch } from './api';
import { toCalendarDay } from './data/period.util';
import { type Invoice } from '@/types';

/**
 * Mark an invoice paid. The server books whatever is still owed, once.
 */
export const markInvoicePaid = async (invoice: Invoice): Promise<boolean> => {
  try {
    const response = await authenticatedFetch(`/api/invoices/${invoice.id}/status`, {
      method: 'PATCH',
      headers: {
        'Content-Type': 'application/json'
      },
      // Dated by the day it is here; the server's UTC day can be tomorrow, or next year.
      body: JSON.stringify({ status: 'paid', date: toCalendarDay(new Date()) })
    });

    const result = await response.json();
    if (!result.success) {
      throw new Error(result.error || result.message || 'Failed to mark invoice as paid');
    }

    toast.success(`Payment recorded for ${invoice.invoice_number}`);
    return true;
  } catch (error) {
    console.error('Error marking invoice as paid:', error);
    toast.error(error instanceof Error ? error.message : 'Failed to record payment');
    return false;
  }
};
