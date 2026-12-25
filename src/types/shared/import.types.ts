// Import and export related types and interfaces

import { type DateRangePeriod } from '@/utils/data/period.util';
import { type DateRange } from './common.types';

// Generic CSV record interface
export interface CSVRecord {
  [key: string]: string;
}

// Payment import specific types
export interface PaymentImportData {
  date: string;
  client_name: string;
  amount: number;
  method: string; // PaymentMethod type
  reference?: string;
  description?: string;
  status: string; // PaymentStatus type
}

export interface PaymentValidationResult {
  isValid: boolean;
  errors: string[];
}

/**
 * The result of validating one row of an import file. Carries the row's
 * position and the parsed record alongside the verdict, so the import screen
 * can point at the line that failed instead of just reporting a count.
 */
export interface ImportRowResult<T> {
  index: number;
  data: T;
  isValid: boolean;
  errors: string[];
  warnings?: string[];
}

// Common field mapping interface used across import/export components
export interface FieldMapping {
  csvField: string;
  dbField: string;
}

// Generic preview data item interface
export interface PreviewDataItem {
  _originalIndex?: number;
  [key: string]: string | number | boolean | null | undefined;
}

// Component props interfaces for import/export modals
export interface ImportExportProps {
  onClose: () => void;
  onImportComplete: () => void;
  /**
   * The list's current period and a way to change it, so a completed import
   * can offer to widen the view to include rows that landed outside it.
   * Omitted by callers with no period concept of their own — clients aren't
   * date-filtered, so ClientImportExport receives none of these.
   */
  currentPeriod?: DateRangePeriod;
  currentCustomRange?: DateRange;
  onPeriodChange?: (period: DateRangePeriod, customRange?: DateRange) => void;
}

/**
 * What a bulk-import call actually did. `span` is the calendar-day range of the
 * rows that landed — computed server-side, from the rows the database actually
 * accepted, not from what the browser submitted. The two differ by exactly the
 * failed rows, which is the case this exists to explain.
 */
export interface ImportOutcome {
  imported: number;
  failed: number;
  errors: string[];
  /** Calendar days of the rows that landed, or null when none did. */
  span: { earliest: string; latest: string } | null;
}

// Note: ClientImportData and ExpenseImportData are now defined in their respective domain types
// to avoid duplication and keep domain-specific types together

// Field definition interface for import/export fields
export interface ImportField {
  key: string;
  label: string;
  required: boolean;
}

// Import field definitions for different data types
export const PAYMENT_FIELDS: ImportField[] = [
  { key: 'date', label: 'Date', required: true },
  { key: 'client_name', label: 'Client Name', required: true },
  { key: 'amount', label: 'Amount', required: true },
  { key: 'method', label: 'Payment Method', required: true },
  { key: 'reference', label: 'Reference/Transaction ID', required: false },
  { key: 'description', label: 'Description/Notes', required: false },
  { key: 'status', label: 'Status', required: false },
  { key: 'refunded_date', label: 'Refund Date', required: false },
  { key: 'invoice_number', label: 'Invoice Number', required: false },
  { key: 'not_income', label: 'Not a Sale (yes/no)', required: false }
];

export const CLIENT_FIELDS: ImportField[] = [
  { key: 'name', label: 'Full Name', required: false },
  { key: 'first_name', label: 'First Name', required: false },
  { key: 'last_name', label: 'Last Name', required: false },
  { key: 'email', label: 'Email', required: true },
  { key: 'phone', label: 'Phone', required: false },
  { key: 'company', label: 'Company', required: false },
  { key: 'address', label: 'Address', required: false },
  { key: 'city', label: 'City', required: false },
  { key: 'state', label: 'State', required: false },
  { key: 'zipCode', label: 'ZIP Code', required: false },
  { key: 'country', label: 'Country', required: false },
  { key: 'tax_id', label: 'Tax ID', required: false },
  { key: 'notes', label: 'Notes', required: false }
];

export const EXPENSE_FIELDS: ImportField[] = [
  { key: 'date', label: 'Date', required: true },
  { key: 'vendor', label: 'Merchant/Vendor', required: true },
  { key: 'amount', label: 'Amount', required: true },
  { key: 'category', label: 'Category', required: false },
  { key: 'description', label: 'Description', required: false },
  { key: 'reference', label: 'Reference', required: false },
  { key: 'tax_amount', label: 'Tax Amount', required: false },
  { key: 'status', label: 'Status', required: false },
  { key: 'notes', label: 'Notes', required: false },
  { key: 'is_billable', label: 'Billable (yes/no)', required: false }
];

