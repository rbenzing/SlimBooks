import { type JwtPayload } from "jsonwebtoken";
import { type InvoiceWithClient } from "./index.js";

/**
 * Public invoice token payload interface
 */
export interface PublicInvoiceTokenPayload extends JwtPayload {
  version?: number;
  invoiceId: number;
  type: string;
}

/**
 * Public invoice display interface
 */
export interface PublicInvoiceDisplay extends Pick<InvoiceWithClient,
  'id' | 'invoice_number' | 'issue_date' | 'due_date' | 'status' | 'amount' | 'total_amount' | 'tax_amount'
  | 'shipping_amount' | 'description' | 'notes' | 'line_items' | 'client_name' | 'client_company'
  | 'client_email' | 'client_phone' | 'client_address' | 'client_city' | 'client_state' | 'client_zip'
  | 'client_country'> {
  companySettings?: Record<string, unknown> | null;
  invoiceTemplate?: string;
  currencySettings?: Record<string, unknown> | null;
  dateTimeSettings?: Record<string, unknown> | null;
}