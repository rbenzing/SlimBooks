// Payment-related types and interfaces
import type { PaymentStatus, PaymentMethod } from '../constants/enums.types';

export interface Payment {
  id: number;
  date: string;
  client_name: string;
  invoice_id?: number;
  amount: number;
  /** `stripe` rows are written by the webhook; nobody records one by hand. */
  method: PaymentMethod | 'stripe';
  reference?: string;
  description?: string;
  status: PaymentStatus;
  /** The day a refunded payment went back, `YYYY-MM-DD`. */
  refunded_date?: string;
  /** Stored as 0 or 1: received money that is not a sale. */
  not_income?: boolean | number;
  /** The invoice's number, in lists. */
  invoice_number?: string | null;
  /** Set when Stripe took the money. */
  stripe_payment_id?: string | null;
  created_at: number;
  updated_at?: number;
}

export interface PaymentFormData {
  date: string;
  client_name: string;
  invoice_id?: number;
  amount: number;
  method: Payment['method'];
  reference?: string;
  description?: string;
  status: PaymentStatus;
  refunded_date?: string;
  not_income?: boolean;
}

// For payment statistics and reports
export interface PaymentStats {
  total_payments: number;
  total_amount: number;
  by_method: Record<PaymentMethod, number>;
  by_status: Record<PaymentStatus, number>;
  by_month: Array<{
    month: string;
    count: number;
    amount: number;
  }>;
  average_payment_amount: number;
}

// For payment filtering and searching
export interface PaymentFilters {
  status?: PaymentStatus | PaymentStatus[];
  method?: PaymentMethod | PaymentMethod[];
  client_name?: string;
  invoice_id?: number;
  date_from?: string;
  date_to?: string;
  amount_min?: number;
  amount_max?: number;
  search?: string;
}

// For bulk operations
export interface BulkPaymentOperation {
  payment_ids: number[];
  operation: 'delete' | 'update_status' | 'export';
  new_status?: PaymentStatus;
}

// Component prop interfaces
export interface PaymentFormProps {
  payment?: Payment | null;
  onSave: (paymentData: PaymentFormData) => void | Promise<void>;
  onCancel: () => void;
  preselectedInvoiceId?: number;
  preselectedClientName?: string;
  preselectedAmount?: number;
}

export interface PaymentViewModalProps {
  payment: Payment | null;
  isOpen: boolean;
  onClose: () => void;
}

export interface PaymentsListProps {
  payments: Payment[];
  onEditPayment: (payment: Payment) => void;
  onDeletePayment: (id: number) => void;
  onViewPayment: (payment: Payment) => void;
  onRefundPayment?: (payment: Payment) => void;
  onBulkDelete?: (ids: number[]) => void;
  onBulkChangeStatus?: (ids: number[], status: string) => void;
  onBulkChangeMethod?: (ids: number[], method: string) => void;
}
// Type guards
/**
 * Type guard to check if an object is a Payment
 */
export function isPayment(obj: unknown): obj is Payment {
  return typeof obj === 'object' && obj !== null && 'id' in obj && 'amount' in obj && 'method' in obj;
}
