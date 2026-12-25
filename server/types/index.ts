// Server-specific types and re-exports
// Note: Cannot directly import from src/ due to TypeScript rootDir constraints

// Server-specific API types
export * from './api.types.js';

// Re-export commonly needed types for server use
export type PaymentStatus = 'received' | 'pending' | 'failed' | 'refunded';
export type PaymentMethod = 'cash' | 'check' | 'bank_transfer' | 'credit_card' | 'paypal' | 'stripe' | 'other';
export interface ExpenseReceipt {
  id: number;
  expense_id: number;
  filename: string;
  content_type: string;
  size: number;
  sha256: string;
  created_at: number;
}

export type InvoiceStatus = 'draft' | 'sent' | 'paid' | 'overdue' | 'cancelled';
export type UserRole = 'admin' | 'user' | 'viewer';

// Base entity interface for database entities
export interface BaseEntity {
  id: number;
  created_at: number;
  updated_at: number;
}

// Essential database entity types for server use
export interface User extends BaseEntity {
  name: string;
  email: string;
  username: string;
  password_hash?: string;
  role: UserRole;
  email_verified: number;
  google_id?: string;
  two_factor_enabled?: number;
  two_factor_secret?: string;
  backup_codes?: string;
  last_login?: number;
  failed_login_attempts: number;
  account_locked_until?: number;
  password_updated_at?: number;
  sessions_revoked_at?: number;
  email_verified_at?: number;
}

export interface UserPublic extends Omit<User, 'password_hash' | 'two_factor_secret' | 'backup_codes'> {}

export interface Client extends BaseEntity {
  name: string;
  first_name?: string;
  last_name?: string;
  /** Optional: the column is nullable and createClient accepts a client without one. */
  email?: string;
  phone?: string;
  company?: string;
  address?: string;
  city?: string;
  state?: string;
  zipCode?: string;
  country?: string;
  tax_id?: string;
  notes?: string;
  stripe_customer_id?: string;
  /** 0/1 — SQLite has no boolean type and the column is INTEGER on both backends. */
  is_active?: number;
}

export interface Invoice extends BaseEntity {
  invoice_number: string;
  client_id: number;
  design_template_id?: number;
  recurring_template_id?: number;
  amount: number;
  tax_amount: number;
  total_amount: number;
  currency?: string;
  status: InvoiceStatus;
  due_date: string;
  issue_date: string;
  description?: string;
  items?: string;
  notes?: string;
  payment_terms?: string;
  stripe_invoice_id?: string;
  stripe_payment_intent_id?: string;
  stripe_payment_link_id?: string;
  stripe_payment_link_url?: string;
  stripe_checkout_session_id?: string;
  type: string;
  client_name?: string;
  client_email?: string;
  client_phone?: string;
  client_address?: string;
  /** Client details kept on an issued invoice, as JSON. Never sent to the browser. */
  billed_to?: string | null;
  deleted_at?: number | null;
  line_items?: string;
  tax_rate_id?: string;
  shipping_amount: number;
  shipping_rate_id?: string;
  email_status: string;
  email_sent_at?: number;
  email_error?: string;
  last_email_attempt?: number;
  /** Raised to end the public links already sent. */
  public_link_version?: number;
}

export interface LineItem {
  id?: number;
  description: string;
  quantity: number;
  unit_price: number;
  total: number;
}

export interface Template extends BaseEntity {
  name: string;
  content: string;
  is_default?: number;
  frequency?: 'monthly' | 'yearly' | 'weekly' | 'daily' | 'once';
}

/** Expense approval workflow. Mirrors ExpenseStatus in src/types/constants/enums.types.ts. */
export type ExpenseStatus = 'pending' | 'approved' | 'rejected' | 'reimbursed';

export const EXPENSE_STATUSES: readonly ExpenseStatus[] = [
  'pending',
  'approved',
  'rejected',
  'reimbursed'
];

export interface Expense extends BaseEntity {
  description: string;
  amount: number;
  currency?: string;
  category?: string;
  date: string;
  vendor?: string;
  status: ExpenseStatus;
  notes?: string;
  receipt_url?: string;
  /** How many files are attached; selected with the expense, not stored. */
  receipt_count?: number;
  is_billable?: boolean;
  client_id?: number;
  project?: string;
}

export interface Payment extends BaseEntity {
  date: string;
  client_name: string;
  invoice_id?: number;
  amount: number;
  method: string;
  reference?: string;
  description?: string;
  status: string;
  refunded_date?: string;
  not_income?: boolean | number;
  /** The invoice's number, in lists. */
  invoice_number?: string | null;
  /** Set when Stripe took the money. */
  stripe_payment_id?: string | null;
}

// Additional server-specific database types
export interface ServiceOptions {
  timeout?: number;
  retries?: number;
  throwOnError?: boolean;
  limit?: number;
  offset?: number;
}

export interface QueryResult {
  changes: number;
  lastInsertRowid: number;
}

// Query parameter type, re-exported here so services building parameterised
// SQL do not need a separate import from database.types.js.
export type { SQLParameter } from './database.types.js';

/**
 * What a guarded mutation did.
 *
 * `refused` is not an error — it is the database declining to break an
 * invariant, and the caller turns it into 409. Distinguishing it from
 * `missing` is what stops a refusal being reported as a 404.
 */
export type MutationOutcome = 'applied' | 'refused' | 'missing';

// Value stored against a settings key (JSON-encoded in the database)
export type SettingValue = string | number | boolean | object | null;

export interface Setting extends BaseEntity {
  key: string;
  value: string;
  category?: string;
  description?: string;
  enabled?: boolean | number | null;
}

// Complete project configuration structure (copied from shared types)
export interface ProjectSettings {
  stripe: {
    enabled: boolean;
    publishable_key: string;
    secret_key?: string;
    webhook_secret?: string;
    test_mode?: boolean;
    configured: boolean;
    /** True once a webhook signing secret is stored, without disclosing it. */
    webhook_configured?: boolean;
    /** True when the credentials came from .env rather than the settings screen. */
    env_configured?: boolean;
  };
  email: {
    enabled: boolean;
    host?: string;
    port?: number;
    user?: string;
    pass?: string;
    email_from?: string;
    smtp_host?: string;
    smtp_port?: number;
    smtp_user?: string;
    smtp_pass?: string;
    configured: boolean;
  };
  security: {
    jwt_secret?: string;
    session_secret?: string;
    require_email_verification?: boolean;
    max_failed_login_attempts?: number;
    account_lockout_duration?: number;
    password_policy?: {
      min_length: number;
      require_uppercase: boolean;
      require_lowercase: boolean;
      require_numbers: boolean;
      require_special: boolean;
    } | undefined;
  };
}

export interface InvoiceWithClient extends Invoice {
  client_name?: string;
  client_email?: string;
  client_company?: string;
  client_address?: string;
  client_city?: string;
  client_state?: string;
  client_zip?: string;
  client_country?: string;
  client_phone?: string;
}

export interface ExpenseFilters {
  category?: string;
  date_from?: string;
  date_to?: string;
  client_id?: number;
  is_billable?: boolean;
  start_date?: string;
  end_date?: string;
  min_amount?: number;
  max_amount?: number;
}