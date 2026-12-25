// Stripe Service - payment links and webhook reconciliation
//
// This is the only place the Stripe secret key is ever read. It is resolved
// from project settings (or .env as the fallback) at the moment it is needed
// and never returned to a caller, so it cannot reach the browser.
//
// The flow this service implements:
//
//   invoice -> payment link -> the client pays on Stripe's page
//           -> webhook -> payment row -> invoice marked paid
//
// Stripe delivers each webhook at least once and retries until it gets a 2xx,
// so every write below has to be safe to run twice.

import Stripe from 'stripe';
import { databaseService } from '../core/DatabaseService.js';
import { auditService } from './AuditService.js';
import { settingsService, type StripeCredentials } from './SettingsService.js';
import { paymentService } from './PaymentService.js';
import { balanceOwed } from './invoiceSettlement.util.js';
import { companyToday } from '../utils/companyDay.util.js';
import { MONEY_TOLERANCE } from '../utils/invoiceRules.util.js';
import { toCents } from '../utils/taxYear.util.js';
import { type Invoice, type Payment } from '../types/index.js';

/**
 * Raised when Stripe is asked to do something before it has been configured.
 * The controller turns this into a 400 rather than a 500 — it is a
 * configuration problem, not a server fault.
 */
export class StripeNotConfiguredError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StripeNotConfiguredError';
  }
}

/** What the settings screen is allowed to know. No credentials. */
export interface StripeStatus {
  enabled: boolean;
  configured: boolean;
  webhookConfigured: boolean;
  testMode: boolean;
  publishableKey: string;
}

export interface StripeAccountSummary {
  id: string;
  display_name: string | null;
  country: string | null;
  default_currency: string | null;
  charges_enabled: boolean;
}

export interface StripeConnectionTestResult {
  success: boolean;
  message: string;
  account?: StripeAccountSummary;
}

export interface StripePaymentLinkSummary {
  id: string;
  url: string;
  invoice_id: number;
  invoice_number: string;
}

export interface StripeWebhookOutcome {
  received: true;
  type: string;
  /** False when the event is one we deliberately ignore. */
  handled: boolean;
  invoice_id?: number;
  payment_id?: number;
  /** True when this delivery is a Stripe retry of an already-processed event. */
  duplicate?: boolean;
}

/**
 * Currencies Stripe expects without a fractional part.
 *
 * Amounts everywhere else in Stripe's API are in the smallest currency unit, so
 * $10.00 is 1000 — but ¥1000 is 1000, not 100000. Sending the wrong one
 * overcharges by a hundredfold, so it is worth spelling out.
 *
 * https://docs.stripe.com/currencies#zero-decimal
 */
const ZERO_DECIMAL_CURRENCIES = new Set([
  'bif', 'clp', 'djf', 'gnf', 'jpy', 'kmf', 'krw', 'mga',
  'pyg', 'rwf', 'ugx', 'vnd', 'vuv', 'xaf', 'xof', 'xpf'
]);

/** Converts a decimal amount to the smallest unit of its currency. */
export const toStripeAmount = (amount: number, currency: string): number => {
  const factor = ZERO_DECIMAL_CURRENCIES.has(currency.toLowerCase()) ? 1 : 100;
  return Math.round(amount * factor);
};

/** Converts a Stripe amount back to the decimal amount we store. */
export const fromStripeAmount = (amount: number, currency: string): number => {
  const factor = ZERO_DECIMAL_CURRENCIES.has(currency.toLowerCase()) ? 1 : 100;
  return amount / factor;
};

/** The id of a field Stripe sends either as an id or as the whole object. */
const idOf = (value: string | { id: string } | null | undefined): string | null =>
  typeof value === 'string' ? value : value?.id ?? null;

/** Recurring invoices store no client name of their own, so it is joined. */
const INVOICE_WITH_CLIENT = `SELECT i.*, COALESCE(c.name, i.client_name) as client_name
       FROM invoices i LEFT JOIN clients c ON i.client_id = c.id`;

/**
 * Stripe Service
 */
export class StripeService {
  /**
   * Clients are cached per secret key rather than per process: an admin can
   * change the key in the settings screen without a restart, and the next call
   * has to use the new one.
   */
  private client: Stripe | null = null;
  private clientSecretKey = '';

  /** Resolved fresh each time so settings changes take effect immediately. */
  private async getCredentials(): Promise<StripeCredentials> {
    return await settingsService.getStripeCredentials();
  }

  /**
   * An SDK client, or an explanation of what is missing.
   */
  private async getClient(): Promise<Stripe> {
    const { enabled, configured, secretKey } = await this.getCredentials();

    if (!enabled) {
      throw new StripeNotConfiguredError('Stripe is not enabled');
    }
    if (!configured || !secretKey) {
      throw new StripeNotConfiguredError(
        'Stripe is not configured - set a secret key in Settings, or STRIPE_SECRET_KEY in .env'
      );
    }

    if (!this.client || this.clientSecretKey !== secretKey) {
      this.client = new Stripe(secretKey);
      this.clientSecretKey = secretKey;
    }

    return this.client;
  }

  /**
   * Configuration state for the settings screen.
   */
  async getStatus(): Promise<StripeStatus> {
    const credentials = await this.getCredentials();

    return {
      enabled: credentials.enabled,
      configured: credentials.configured,
      webhookConfigured: !!credentials.webhookSecret,
      testMode: credentials.testMode,
      publishableKey: credentials.publishableKey
    };
  }

  /**
   * Verify the stored keys against Stripe by fetching the account they belong
   * to. This is the real call — a key that is well-formed but revoked fails
   * here, which is the whole point of a connection test.
   */
  async testConnection(): Promise<StripeConnectionTestResult> {
    let stripe: Stripe;
    try {
      stripe = await this.getClient();
    } catch (error) {
      return { success: false, message: (error as Error).message };
    }

    try {
      // `null` means "the account these keys belong to" — the point of the test.
      const account = await stripe.accounts.retrieve(null);

      return {
        success: true,
        message: 'Stripe connection successful',
        account: {
          id: account.id,
          display_name: account.settings?.dashboard?.display_name ?? account.business_profile?.name ?? null,
          country: account.country ?? null,
          default_currency: account.default_currency ?? null,
          charges_enabled: account.charges_enabled ?? false
        }
      };
    } catch (error) {
      return {
        success: false,
        message: this.describeError(error)
      };
    }
  }

  /**
   * Create — or return — the payment link for an invoice.
   *
   * Minting a second link for an invoice that already has one would leave two
   * live ways to pay the same bill, so a stored link is handed back as-is.
   */
  async createPaymentLinkForInvoice(invoiceId: number): Promise<StripePaymentLinkSummary> {
    if (!invoiceId || typeof invoiceId !== 'number') {
      throw new Error('Valid invoice ID is required');
    }

    const stripe = await this.getClient();
    const invoice = await databaseService.getOne<Invoice>(
      'SELECT * FROM invoices WHERE id = ? AND deleted_at IS NULL',
      [invoiceId]
    );

    if (!invoice) {
      throw new Error('Invoice not found');
    }
    if (invoice.status === 'paid') {
      throw new Error('Invoice is already paid');
    }
    if (invoice.status === 'cancelled') {
      throw new Error('This invoice is cancelled, so there is no payment to collect');
    }

    if (invoice.stripe_payment_link_id && invoice.stripe_payment_link_url) {
      return {
        id: invoice.stripe_payment_link_id,
        url: invoice.stripe_payment_link_url,
        invoice_id: invoice.id,
        invoice_number: invoice.invoice_number
      };
    }

    const amount = await balanceOwed(invoice);
    if (!(amount > MONEY_TOLERANCE)) {
      throw new Error('Nothing is owed on this invoice, so there is no payment to collect');
    }

    const { currency } = await this.getCredentials();

    // Payment links take a Price, not an inline amount, so the price and its
    // product are created first. `product_data` keeps that to one round trip.
    const price = await stripe.prices.create({
      currency,
      unit_amount: toStripeAmount(amount, currency),
      product_data: { name: `Invoice ${invoice.invoice_number}` }
    });

    // The metadata is the reconciliation key. It is set in both places on
    // purpose: `metadata` reaches the checkout session, and
    // `payment_intent_data.metadata` reaches the payment intent, so whichever
    // event arrives first can find its way back to this invoice.
    const metadata = {
      invoice_id: String(invoice.id),
      invoice_number: invoice.invoice_number
    };

    const paymentLink = await stripe.paymentLinks.create({
      line_items: [{ price: price.id, quantity: 1 }],
      metadata,
      payment_intent_data: { metadata },
      // Stripe closes the link itself, even if we never get to deactivate it.
      restrictions: { completed_sessions: { limit: 1 } }
    });

    const now = databaseService.dialect.now();
    await databaseService.executeQuery(`
      UPDATE invoices
      SET stripe_payment_link_id = ?, stripe_payment_link_url = ?, updated_at = ${now}
      WHERE id = ?
    `, [paymentLink.id, paymentLink.url, invoice.id]);

    return {
      id: paymentLink.id,
      url: paymentLink.url,
      invoice_id: invoice.id,
      invoice_number: invoice.invoice_number
    };
  }

  /**
   * Take a payment link out of service and forget it, so the next request for
   * this invoice mints a fresh one.
   */
  async deactivatePaymentLink(linkId: string): Promise<void> {
    if (!linkId || typeof linkId !== 'string') {
      throw new Error('Valid payment link ID is required');
    }

    const stripe = await this.getClient();
    await stripe.paymentLinks.update(linkId, { active: false });

    const now = databaseService.dialect.now();
    await databaseService.executeQuery(`
      UPDATE invoices
      SET stripe_payment_link_id = NULL, stripe_payment_link_url = NULL, updated_at = ${now}
      WHERE stripe_payment_link_id = ?
    `, [linkId]);
  }

  /**
   * Retire an invoice's payment link once it would charge the wrong thing: the
   * amount changed, or there is nothing left to pay.
   *
   * The link is forgotten first and Stripe is told second. A failure to reach
   * Stripe must not block the change to the invoice, and must not leave the old
   * link to be handed out again.
   */
  async retirePaymentLink(invoiceId: number): Promise<void> {
    const invoice = await databaseService.getOne<{ stripe_payment_link_id: string | null }>(
      'SELECT stripe_payment_link_id FROM invoices WHERE id = ?',
      [invoiceId]
    );
    const linkId = invoice?.stripe_payment_link_id;
    if (!linkId) return;

    await databaseService.executeQuery(`
      UPDATE invoices
      SET stripe_payment_link_id = NULL, stripe_payment_link_url = NULL, updated_at = ${databaseService.dialect.now()}
      WHERE id = ?
    `, [invoiceId]);

    try {
      const stripe = await this.getClient();
      await stripe.paymentLinks.update(linkId, { active: false });
    } catch (error) {
      console.warn(
        `Could not deactivate Stripe payment link ${linkId} - deactivate it in the Stripe dashboard: ` +
          this.describeError(error)
      );
    }
  }

  /**
   * Verify and process a webhook delivery.
   *
   * The signature is checked against the raw request body — not a re-serialised
   * copy of it, which would not match the bytes Stripe signed. An unverified
   * body is refused outright: this endpoint is public, and without the check
   * anyone could post a payment into the ledger.
   */
  async handleWebhook(rawBody: Buffer | string, signature: string): Promise<StripeWebhookOutcome> {
    const { webhookSecret } = await this.getCredentials();

    if (!webhookSecret) {
      throw new StripeNotConfiguredError(
        'Webhook signing secret is not configured - set it in Settings, or STRIPE_WEBHOOK_SECRET in .env'
      );
    }
    if (!signature) {
      throw new Error('Missing stripe-signature header');
    }

    const stripe = await this.getClient();
    const event = stripe.webhooks.constructEvent(rawBody, signature, webhookSecret);

    // Stripe retries on every non-2xx and on timeout, and an ephemeral restart
    // mid-processing replays the delivery. The event id is the idempotency key:
    // the insert either claims the event or tells us someone already handled it.
    // Claim and reconciliation commit together — a claim that outlived a failed
    // booking would make the retry a "duplicate" and lose the payment.
    const outcome = await databaseService.withTransaction(async (): Promise<StripeWebhookOutcome> => {
      if (!await this.claim(event.id, event.type)) {
        return { received: true, type: event.type, handled: false, duplicate: true };
      }

      switch (event.type) {
        case 'checkout.session.completed': {
          const session = event.data.object;
          if (session.payment_status !== 'paid') {
            return { received: true, type: event.type, handled: false };
          }
          return this.reconcileCheckoutSession(session, event.type);
        }

        case 'payment_intent.succeeded':
          return this.reconcilePaymentIntent(event.data.object, event.type);

        case 'charge.refunded': {
          const charge = event.data.object;
          const intent = idOf(charge.payment_intent);
          return this.takeBack(event.type, {
            intent,
            // The charge reports everything refunded so far, not this refund.
            total: fromStripeAmount(charge.amount_refunded, charge.currency),
            reference: `refund:${intent}`,
            description: 'Stripe refund',
            metadata: charge.metadata
          });
        }

        case 'charge.dispute.funds_withdrawn': {
          const dispute = event.data.object;
          return this.takeBack(event.type, {
            intent: idOf(dispute.payment_intent),
            total: fromStripeAmount(dispute.amount, dispute.currency),
            reference: `dispute:${dispute.id}`,
            description: 'Stripe dispute'
          });
        }

        case 'charge.dispute.funds_reinstated':
          return this.putBack(event.type, event.data.object);

        default:
          // Acknowledged and ignored. Returning an error for an event we do not
          // care about would make Stripe retry it for days.
          return { received: true, type: event.type, handled: false };
      }
    });

    // After the commit, so a change that was rolled back leaves no record. A
    // second event for a booked payment writes nothing and has no payment id.
    const takenBack = event.type === 'charge.refunded' || event.type === 'charge.dispute.funds_withdrawn';
    const returned = event.type === 'charge.dispute.funds_reinstated';
    if (outcome.handled && (takenBack || returned || outcome.payment_id !== undefined)) {
      await auditService.record({
        action: takenBack ? 'payment.update' : 'payment.create',
        outcome: 'success',
        targetType: 'invoice',
        targetId: outcome.invoice_id ?? null,
        details: { source: 'stripe', event: event.id, type: event.type }
      });
    }

    // Outside the transaction: it calls Stripe.
    if (outcome.invoice_id !== undefined) {
      await this.retirePaymentLink(outcome.invoice_id);
    }

    return outcome;
  }

  /** What has been booked as taken back under one reference, and from where. */
  private async takenBack(reference: string): Promise<{ total: number; row: Payment | null }> {
    const rows = await databaseService.getMany<Payment>(
      `SELECT * FROM payments WHERE reference = ? AND status = 'refunded' AND deleted_at IS NULL`,
      [reference]
    );
    return { total: toCents(rows.reduce((sum, row) => sum + Number(row.amount), 0)), row: rows[0] ?? null };
  }

  /**
   * Record money Stripe has returned to the client.
   *
   * The receipt stays on the day it arrived and the refund counts on the day it
   * left. A partial one splits the payment, so both amounts stay in the books.
   */
  private async takeBack(
    eventType: string,
    { intent, total, reference, description, metadata }: {
      intent: string | null;
      /** Everything that should be booked under this reference. */
      total: number;
      reference: string;
      description: string;
      /** The charge's, naming the invoice it paid. */
      metadata?: Stripe.Metadata | null;
    }
  ): Promise<StripeWebhookOutcome> {
    const ignored = { received: true, type: eventType, handled: false } as const;
    if (!intent) return ignored;

    const receipts = await databaseService.getMany<Payment>(
      `SELECT * FROM payments
       WHERE method = 'stripe' AND status = 'received' AND deleted_at IS NULL
       AND (stripe_payment_id = ? OR reference = ?)
       ORDER BY id`,
      [intent, intent]
    );

    let owed = toCents(total - (await this.takenBack(reference)).total);
    let invoiceId: number | undefined;
    let booked = false;
    const today = await companyToday();
    // The webhook retires the link itself, outside its transaction.
    const quietly = { retireLinks: false, fromStripe: true };

    for (const receipt of receipts) {
      if (owed <= MONEY_TOLERANCE) break;
      const amount = Number(receipt.amount);
      const taken = Math.min(amount, owed);

      await paymentService.refundPayment(receipt.id, { amount: taken, date: today, reference, description }, quietly);

      owed = toCents(owed - taken);
      invoiceId = receipt.invoice_id ?? invoiceId;
      booked = true;
    }

    if (!booked) {
      // Failing releases the event, so Stripe sends it again. Dropping it would
      // leave the receipt, booked later, standing at the full amount.
      if (owed > MONEY_TOLERANCE && await this.findInvoiceByMetadata(metadata) && !await this.everBooked(intent)) {
        throw new Error(`Stripe ${eventType} for ${intent}: the payment has not been booked yet`);
      }
      console.warn(`Stripe ${eventType} for ${intent}: no received payment to take it from`);
      return ignored;
    }
    return { received: true, type: eventType, handled: true, ...(invoiceId && { invoice_id: invoiceId }) };
  }

  /** Whether this charge was ever booked: the claim outlives a removed payment. */
  private async everBooked(intent: string): Promise<boolean> {
    return !!await databaseService.getOne(
      'SELECT event_id FROM stripe_events WHERE event_id = ?', [`payment:${intent}`]
    );
  }

  /** A dispute decided for us: the money arrives again, on the day it returns. */
  private async putBack(eventType: string, dispute: Stripe.Dispute): Promise<StripeWebhookOutcome> {
    const ignored = { received: true, type: eventType, handled: false } as const;
    const intent = idOf(dispute.payment_intent);
    const { total, row } = await this.takenBack(`dispute:${dispute.id}`);
    if (!intent || !row || !await this.claim(`reinstated:${dispute.id}`, 'payment')) return ignored;

    const paymentId = await paymentService.createPayment({
      date: await companyToday(),
      client_name: row.client_name,
      ...(row.invoice_id && { invoice_id: row.invoice_id }),
      amount: total,
      method: 'stripe',
      status: 'received',
      reference: intent,
      description: 'Stripe dispute won'
    }, { retireLinks: false, alreadyTaken: true });

    return {
      received: true,
      type: eventType,
      handled: true,
      payment_id: paymentId,
      ...(row.invoice_id && { invoice_id: row.invoice_id })
    };
  }

  /** Take an idempotency key; false if it was already taken. */
  private async claim(key: string, type: string): Promise<boolean> {
    const result = await databaseService.executeQuery(
      databaseService.dialect.insertIgnore('stripe_events', ['event_id', 'event_type']),
      [key, type]
    );
    return result.changes > 0;
  }

  /**
   * Book a completed checkout.
   */
  private async reconcileCheckoutSession(
    session: Stripe.Checkout.Session,
    eventType: string
  ): Promise<StripeWebhookOutcome> {
    const invoice = await this.findInvoiceForSession(session);
    if (!invoice) {
      return { received: true, type: eventType, handled: false };
    }

    const currency = session.currency || invoice.currency || 'usd';
    const amount = session.amount_total !== null && session.amount_total !== undefined
      ? fromStripeAmount(session.amount_total, currency)
      : (invoice.total_amount || invoice.amount);

    const paymentIntentId = typeof session.payment_intent === 'string'
      ? session.payment_intent
      : session.payment_intent?.id ?? null;

    // Keyed by the payment intent, which the intent event carries too.
    const paymentId = await this.recordPayment({
      invoice,
      amount,
      stripePaymentId: paymentIntentId ?? session.id
    });

    const now = databaseService.dialect.now();
    await databaseService.executeQuery(`
      UPDATE invoices
      SET stripe_checkout_session_id = ?,
          stripe_payment_intent_id = COALESCE(?, stripe_payment_intent_id),
          updated_at = ${now}
      WHERE id = ?
    `, [session.id, paymentIntentId, invoice.id]);

    return {
      received: true,
      type: eventType,
      handled: true,
      invoice_id: invoice.id,
      ...(paymentId !== null && { payment_id: paymentId })
    };
  }

  /**
   * Book a succeeded payment intent.
   *
   * A checkout normally raises both this and `checkout.session.completed`; the
   * duplicate is absorbed by `recordPayment`, which books each payment intent
   * once.
   */
  private async reconcilePaymentIntent(
    paymentIntent: Stripe.PaymentIntent,
    eventType: string
  ): Promise<StripeWebhookOutcome> {
    const invoice = await this.findInvoiceByMetadata(paymentIntent.metadata)
      ?? await this.findInvoiceByColumn('stripe_payment_intent_id', paymentIntent.id);

    if (!invoice) {
      return { received: true, type: eventType, handled: false };
    }

    const currency = paymentIntent.currency || invoice.currency || 'usd';
    const paymentId = await this.recordPayment({
      invoice,
      amount: fromStripeAmount(paymentIntent.amount_received || paymentIntent.amount, currency),
      stripePaymentId: paymentIntent.id
    });

    const now = databaseService.dialect.now();
    await databaseService.executeQuery(`
      UPDATE invoices
      SET stripe_payment_intent_id = ?, updated_at = ${now}
      WHERE id = ?
    `, [paymentIntent.id, invoice.id]);

    return {
      received: true,
      type: eventType,
      handled: true,
      invoice_id: invoice.id,
      ...(paymentId !== null && { payment_id: paymentId })
    };
  }

  /**
   * Write the payment row, unless this money is already in the ledger.
   *
   * The same charge arrives twice when a checkout raises both a session and an
   * intent event. It is matched by payment intent, never by invoice: a second
   * charge against one invoice is real money and has to show up in the books.
   *
   * Returns null when nothing was written.
   */
  private async recordPayment(args: {
    invoice: Invoice;
    amount: number;
    /** The payment intent id, or the session id when there is no intent. */
    stripePaymentId: string;
  }): Promise<number | null> {
    const { invoice, amount, stripePaymentId } = args;

    // Claimed as well as looked up, so two deliveries in flight cannot both book.
    if (!await this.claim(`payment:${stripePaymentId}`, 'payment')) {
      return null;
    }

    // Rows booked from a session before 3.2 carry the intent in `reference`.
    const alreadyRecorded = await databaseService.getOne<{ id: number }>(
      `SELECT id FROM payments
       WHERE method = 'stripe' AND (stripe_payment_id = ? OR reference = ?) AND deleted_at IS NULL`,
      [stripePaymentId, stripePaymentId]
    );
    if (alreadyRecorded) {
      return null;
    }

    if (!amount || amount <= 0) {
      return null;
    }

    return paymentService.createPayment({
      date: await companyToday(),
      client_name: invoice.client_name || 'Unknown',
      invoice_id: invoice.id,
      amount,
      method: 'stripe',
      status: 'received',
      reference: stripePaymentId,
      description: `Stripe payment for invoice ${invoice.invoice_number}`,
      stripe_payment_id: stripePaymentId
    });
  }

  /**
   * Find the invoice a checkout belongs to, most reliable route first.
   */
  private async findInvoiceForSession(session: Stripe.Checkout.Session): Promise<Invoice | null> {
    const paymentLinkId = typeof session.payment_link === 'string'
      ? session.payment_link
      : session.payment_link?.id;

    return await this.findInvoiceByMetadata(session.metadata)
      ?? (paymentLinkId ? await this.findInvoiceByColumn('stripe_payment_link_id', paymentLinkId) : null)
      ?? await this.findInvoiceByColumn('stripe_checkout_session_id', session.id);
  }

  private async findInvoiceByMetadata(metadata: Stripe.Metadata | null | undefined): Promise<Invoice | null> {
    const invoiceId = Number(metadata?.invoice_id);
    if (!Number.isInteger(invoiceId) || invoiceId <= 0) {
      return null;
    }

    return await databaseService.getOne<Invoice>(
      `${INVOICE_WITH_CLIENT} WHERE i.id = ? AND i.deleted_at IS NULL`,
      [invoiceId]
    );
  }

  private async findInvoiceByColumn(column: string, value: string): Promise<Invoice | null> {
    if (!value) return null;

    return await databaseService.getOne<Invoice>(
      `${INVOICE_WITH_CLIENT} WHERE i.${column} = ? AND i.deleted_at IS NULL`,
      [value]
    );
  }

  /**
   * Stripe's own message where there is one, since it says far more than
   * "request failed" — a revoked key, a wrong mode, an amount below the
   * minimum all read differently.
   */
  private describeError(error: unknown): string {
    if (error instanceof Stripe.errors.StripeError) {
      return error.message;
    }
    return (error as Error)?.message || 'Stripe request failed';
  }
}

export const stripeService = new StripeService();
