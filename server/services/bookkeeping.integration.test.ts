/**
 * Bookkeeping regressions, against a real engine.
 *
 * Numbering, recurring billing, Stripe reconciliation and the list endpoints,
 * run over the real schema rather than a statement-matching mock: every defect
 * here was about what the database ends up holding. SQLite always runs; MySQL
 * runs too when TEST_MYSQL_URL is set.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import jwt from 'jsonwebtoken';
import { authConfig } from '../config/index.js';
import express from 'express';
import { request as httpRequest, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { TaxYearReportData } from '../types/api.types.js';
import { receiptService } from './ReceiptService.js';

vi.mock('../middleware/auth.js', () => {
  const pass = (_req: unknown, _res: unknown, next: () => void) => next();
  return { requireAuth: pass, requireAdmin: pass, optionalAuth: pass, requireOwnershipOrAdmin: () => pass };
});

const stripeApi = {
  accounts: { retrieve: vi.fn() },
  prices: { create: vi.fn() },
  paymentLinks: { create: vi.fn(), update: vi.fn() },
  webhooks: { constructEvent: vi.fn() }
};

vi.mock('stripe', () => {
  const Stripe = function () {
    return stripeApi;
  } as unknown as { errors: { StripeError: typeof Error } };
  Stripe.errors = { StripeError: class extends Error {} };
  return { default: Stripe };
});

const { initializeDatabase, closeDatabase } = await import('../database/index.js');
const { scratchSettingsFrom, ensureScratchDatabase } = await import('../database/mysqlScratch.test-helper.js');
const { databaseService } = await import('../core/DatabaseService.js');
const { settingsService } = await import('./SettingsService.js');
const { clientService } = await import('./ClientService.js');
const { invoiceService } = await import('./InvoiceService.js');
const { paymentService } = await import('./PaymentService.js');
const { expenseService } = await import('./ExpenseService.js');
const { reportService } = await import('./ReportService.js');
const { stripeService } = await import('./StripeService.js');
const { invoiceNumberService } = await import('./InvoiceNumberService.js');
const { recurringInvoiceTemplateService: templates } = await import('./RecurringInvoiceTemplateService.js');
const { recurringInvoiceProcessorService: processor } = await import('./RecurringInvoiceProcessorService.js');
const { default: expenseRoutes } = await import('../routes/expenseRoutes.js');
const { default: clientRoutes } = await import('../routes/clientRoutes.js');
const { default: invoiceRoutes } = await import('../routes/invoiceRoutes.js');
const { default: paymentRoutes } = await import('../routes/paymentRoutes.js');
const { default: reportRoutes } = await import('../routes/reportRoutes.js');
const { errorHandler } = await import('../middleware/index.js');
const { auditService } = await import('./AuditService.js');
const { activeDatabase } = await import('../database/index.js');
const { applyDataRepairsAndMarkMigrationsApplied } = await import('../database/migrations/index.js');
const { markOverdueInvoices } = await import('./invoiceSettlement.util.js');
const { utcCalendarDay } = await import('../utils/utcTime.util.js');

const mysqlUrl = process.env.TEST_MYSQL_URL;
const backends = mysqlUrl ? ['sqlite', 'mysql'] : ['sqlite'];

const TABLES = [
  'payments', 'invoices', 'recurring_invoice_templates', 'expenses', 'clients',
  'counters', 'settings', 'stripe_events', 'audit_log'
];

interface Reply { status: number; body: { success: boolean; data?: unknown; error?: string } }

let server: Server;
let origin: string;

const call = (method: string, path: string, body?: unknown): Promise<Reply> =>
  new Promise((resolve, reject) => {
    const payload = body === undefined ? '' : JSON.stringify(body);
    const req = httpRequest(
      `${origin}${path}`,
      { method, headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(payload) } },
      response => {
        const chunks: Buffer[] = [];
        response.on('data', chunk => chunks.push(chunk as Buffer));
        response.on('end', () => resolve({
          status: response.statusCode ?? 0,
          body: JSON.parse(Buffer.concat(chunks).toString() || '{}') as Reply['body']
        }));
      }
    );
    req.on('error', reject);
    req.end(payload);
  });

const count = async (table: string): Promise<number> =>
  Number((await databaseService.getOne<{ n: number }>(`SELECT COUNT(*) as n FROM ${table}`))!.n);

const counter = async (name: string): Promise<number> =>
  Number((await databaseService.getOne<{ value: number }>(
    'SELECT value FROM counters WHERE name = ?', [name]
  ))?.value ?? 0);

const aClient = (name = 'Acme Ltd') => clientService.createClient({ name });

const aTemplate = (clientId: number, over: Record<string, unknown> = {}) =>
  templates.createRecurringTemplate({
    name: 'Retainer',
    client_id: clientId,
    amount: 100,
    frequency: 'monthly',
    payment_terms: 'net_30',
    next_invoice_date: '2026-01-31',
    ...over
  } as never);

const anInvoice = async (clientId: number, amount = 100) =>
  invoiceService.createInvoice({ client_id: clientId, amount, status: 'sent' });

const periods = async (templateId: number): Promise<string[]> =>
  (await databaseService.getMany<{ recurring_period_date: string }>(
    'SELECT recurring_period_date FROM invoices WHERE recurring_template_id = ? ORDER BY recurring_period_date',
    [templateId]
  )).map(row => row.recurring_period_date);

const invoiceRow = (id: number) =>
  databaseService.getOne<Record<string, unknown>>('SELECT * FROM invoices WHERE id = ?', [id]);

const deliver = (type: string, object: Record<string, unknown>, eventId: string) => {
  stripeApi.webhooks.constructEvent.mockReturnValue({ id: eventId, type, data: { object } });
  return stripeService.handleWebhook(Buffer.from('{}'), 'sig');
};

const session = (invoiceId: number, intent: string, id = `cs_${intent}`) => ({
  id, payment_status: 'paid', payment_intent: intent, payment_link: 'plink_1',
  amount_total: 10000, currency: 'usd', metadata: { invoice_id: String(invoiceId) }
});

const intentObject = (invoiceId: number, id: string) => ({
  id, amount: 10000, amount_received: 10000, currency: 'usd',
  metadata: { invoice_id: String(invoiceId) }
});

describe.each(backends)('bookkeeping on %s', backend => {
  let dir: string;

  beforeAll(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    dir = mkdtempSync(join(tmpdir(), 'slimbooks-books-'));
    const paths = { dataDir: dir, dbFile: join(dir, 'books.db') };

    if (backend === 'mysql') {
      const settings = scratchSettingsFrom(mysqlUrl!, 'bookkeeping');
      await ensureScratchDatabase(settings);
      await initializeDatabase({ paths, database: settings }, { seed: false });
    } else {
      await initializeDatabase({ paths, database: { driver: 'sqlite' } as never }, { seed: false });
    }

    const app = express();
    app.use(express.json());
    app.use('/api/expenses', expenseRoutes);
    app.use('/api/clients', clientRoutes);
    app.use('/api/invoices', invoiceRoutes);
    app.use('/api/payments', paymentRoutes);
    app.use('/api/reports', reportRoutes);
    app.use(errorHandler);
    await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 120_000);

  afterAll(async () => {
    await new Promise<void>(resolve => { server.close(() => resolve()); });
    await closeDatabase();
    rmSync(dir, { recursive: true, force: true });
  }, 120_000);

  beforeEach(async () => {
    for (const table of TABLES) await databaseService.executeQuery(`DELETE FROM ${table}`);

    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(settingsService, 'getStripeCredentials').mockResolvedValue({
      enabled: true, testMode: true, secretKey: 'sk_test', publishableKey: 'pk_test',
      webhookSecret: 'whsec', configured: true, currency: 'usd'
    });
    stripeApi.prices.create.mockReset().mockResolvedValue({ id: 'price_1' });
    stripeApi.paymentLinks.create.mockReset().mockResolvedValue({ id: 'plink_1', url: 'https://pay/1' });
    stripeApi.paymentLinks.update.mockReset().mockResolvedValue({});
  }, 60_000);

  const money = (invoiceId: number, amount: number, over: Record<string, unknown> = {}) =>
    paymentService.createPayment({
      date: '2026-03-10', client_name: 'Acme Ltd', invoice_id: invoiceId,
      amount, method: 'check', ...over
    } as never);

  const paid = async (invoiceId: number): Promise<number> =>
    (await paymentService.getPaymentsByInvoiceId(invoiceId))
      .filter(payment => payment.status === 'received')
      .reduce((sum, payment) => sum + Number(payment.amount), 0);

  const bill = async (over: Record<string, unknown> = {}) =>
    invoiceService.createInvoice({
      client_id: await aClient(), amount: 100, tax_amount: 10, total_amount: 110,
      status: 'sent', issue_date: '2026-02-01', due_date: '2099-01-01', ...over
    } as never);

  describe('an issued invoice keeps the details it was billed to', () => {
    const before = {
      name: 'Acme Ltd', company: 'Acme Holdings', email: 'old@acme.test', phone: '555-0100',
      address: '1 Old Road', city: 'Leeds', state: 'WY', zipCode: '11111', country: 'UK'
    };
    const after = {
      name: 'Acme Group', company: 'Acme Plc', phone: '555-0199',
      address: '9 New Street', city: 'York', state: 'NY', zipCode: '22222', country: 'US'
    };
    const billedBefore = {
      client_name: 'Acme Ltd', client_company: 'Acme Holdings', client_phone: '555-0100',
      client_address: '1 Old Road', client_city: 'Leeds', client_state: 'WY', client_zip: '11111',
      client_country: 'UK'
    };
    const billedAfter = {
      client_name: 'Acme Group', client_company: 'Acme Plc', client_phone: '555-0199',
      client_address: '9 New Street', client_city: 'York', client_state: 'NY', client_zip: '22222',
      client_country: 'US'
    };

    const issue = async (clientId: number, status = 'sent') =>
      invoiceService.createInvoice({ client_id: clientId, amount: 100, status, due_date: '2099-01-01' } as never);

    it('when the client is later renamed and moved', async () => {
      const client = await clientService.createClient(before);
      const id = await issue(client);

      await clientService.updateClient(client, after);

      expect(await invoiceService.getInvoiceById(id)).toMatchObject(billedBefore);
      expect((await invoiceService.getAllInvoices()).invoices[0]!.client_name).toBe('Acme Ltd');
      expect(await invoiceService.getRecentInvoices(1)).toMatchObject([{ client_name: 'Acme Ltd' }]);
      expect(await invoiceService.getInvoicesByClientId(client)).toMatchObject([{ client_name: 'Acme Ltd' }]);
    });

    it('on the page the client is sent, which carries no internal copy', async () => {
      const client = await clientService.createClient(before);
      const id = await issue(client);
      await clientService.updateClient(client, after);
      const { token } = await invoiceService.generatePublicInvoiceToken(id, 'http://books.test');

      const shown = await invoiceService.getPublicInvoiceById(id, token);

      expect(shown).toMatchObject(billedBefore);
      expect(shown).not.toHaveProperty('billed_to');
    });

    it('while a draft follows the client', async () => {
      const client = await clientService.createClient(before);
      const id = await issue(client, 'draft');

      await clientService.updateClient(client, after);

      expect(await invoiceService.getInvoiceById(id)).toMatchObject(billedAfter);
    });

    it('through a second change, while a newer invoice takes the newer details', async () => {
      const client = await clientService.createClient(before);
      const first = await issue(client);
      await clientService.updateClient(client, after);
      const second = await issue(client);

      await clientService.updateClient(client, { name: 'Acme Again', address: '3 Third Way' });

      expect(await invoiceService.getInvoiceById(first)).toMatchObject(billedBefore);
      expect(await invoiceService.getInvoiceById(second)).toMatchObject(billedAfter);
    });

    it('but is still emailed at the client\'s current address', async () => {
      const client = await clientService.createClient(before);
      const id = await issue(client);

      await clientService.updateClient(client, { email: 'new@acme.test' });

      expect((await invoiceService.getInvoiceById(id))!.client_email).toBe('new@acme.test');
    });

    it('until it is saved again while nothing has been paid on it', async () => {
      const client = await clientService.createClient(before);
      const id = await issue(client);
      await clientService.updateClient(client, after);

      await invoiceService.updateInvoice(id, { client_id: client, notes: 'corrected' });

      expect(await invoiceService.getInvoiceById(id)).toMatchObject(billedAfter);
    });

    it('for good once money is recorded against it', async () => {
      const client = await clientService.createClient(before);
      const id = await issue(client);
      await money(id, 40);
      await clientService.updateClient(client, after);

      await invoiceService.updateInvoice(id, { client_id: client, notes: 'thanks' });

      expect(await invoiceService.getInvoiceById(id)).toMatchObject(billedBefore);
    });
  });

  describe('overdue invoices', () => {
    const status = async (id: number) => (await invoiceRow(id))!.status;
    const today = () => utcCalendarDay(new Date());

    it('marks a sent invoice the day after it was due', async () => {
      const late = await bill({ due_date: '2026-01-01' });
      const dueToday = await bill({ due_date: today() });

      await markOverdueInvoices();

      expect([await status(late), await status(dueToday)]).toEqual(['overdue', 'sent']);
    });

    it('leaves drafts, paid and cancelled invoices alone', async () => {
      const draft = await bill({ due_date: '2026-01-01', status: 'draft' });
      const settled = await bill({ due_date: '2026-01-01' });
      await money(settled, 110);
      const cancelled = await bill({ due_date: '2026-01-01', status: 'cancelled' });

      await markOverdueInvoices();

      expect([await status(draft), await status(settled), await status(cancelled)])
        .toEqual(['draft', 'paid', 'cancelled']);
    });

    it('takes the mark off when the due date is moved out', async () => {
      const id = await bill({ due_date: '2026-01-01' });
      await markOverdueInvoices();

      await invoiceService.updateInvoice(id, { due_date: '2099-01-01' });
      await markOverdueInvoices();

      expect(await status(id)).toBe('sent');
    });

    it('stays overdue when it is sent again', async () => {
      const id = await bill({ due_date: '2026-01-01' });
      await markOverdueInvoices();

      await invoiceService.markInvoiceAsSent(id);

      expect(await status(id)).toBe('overdue');
    });
  });

  describe('invoice status follows the money', () => {
    // Only a processor can take more than is owed; a hand entry is refused.
    it('keeps the day it was settled when more money arrives', async () => {
      const id = await bill();
      await money(id, 110, { date: '2026-03-10' });

      await paymentService.createPayment(
        { date: '2026-04-01', client_name: 'Acme Ltd', invoice_id: id, amount: 5, method: 'stripe' },
        { alreadyTaken: true }
      );

      expect((await invoiceRow(id))!.paid_date).toBe('2026-03-10');
    });

    it('is paid, dated by the payment, once received in full', async () => {
      const id = await bill();
      await money(id, 60);
      expect((await invoiceRow(id))!.status).toBe('sent');

      await money(id, 50, { date: '2026-03-20' });

      expect(await invoiceRow(id)).toMatchObject({ status: 'paid', paid_date: '2026-03-20' });
    });

    it.each([
      ['refunded', (payment: number) => paymentService.updatePaymentStatus(payment, 'refunded')],
      ['edited down', (payment: number) => paymentService.updatePayment(payment, { amount: 1 })],
      ['deleted', (payment: number) => paymentService.deletePayment(payment)],
      ['bulk deleted', (payment: number) => paymentService.bulkDeletePayments([payment])]
    ])('is owed again when the payment is %s', async (_name, undo) => {
      const id = await bill();
      const payment = await money(id, 110);

      await undo(payment);

      expect(await invoiceRow(id)).toMatchObject({ status: 'sent', paid_date: null });
    });
  });

  describe('marking an invoice paid', () => {
    const markPaid = (id: number) => call('PATCH', `/api/invoices/${id}/status`, { status: 'paid' });

    it('books only what is still owed', async () => {
      const id = await bill();
      await money(id, 60);

      expect((await markPaid(id)).status).toBe(200);

      expect(await paid(id)).toBe(110);
      expect((await invoiceRow(id))!.status).toBe('paid');
    });

    it('books it once however many times it is asked at once', async () => {
      const id = await bill();

      await Promise.all([markPaid(id), markPaid(id), markPaid(id)]);

      expect(await paid(id)).toBe(110);
      expect(await count('payments')).toBe(1);
    });
  });

  describe('records with money against them', () => {
    const put = (id: number, invoiceData: Record<string, unknown>) =>
      call('PUT', `/api/invoices/${id}`, { invoiceData });
    const setStatus = (id: number, status: string) =>
      call('PATCH', `/api/invoices/${id}/status`, { status });

    it.each([
      { amount: 1 }, { total_amount: 1 }, { tax_amount: 0 }, { issue_date: '2026-03-01' },
      { invoice_number: 'OTHER-1' }, { line_items: '[]' }
    ])('keeps the figures of a part-paid invoice against %o', async change => {
      const id = await bill();
      await money(id, 60);
      const before = await invoiceRow(id);

      expect((await put(id, change)).status).toBe(400);
      expect(await invoiceRow(id)).toEqual(before);
    });

    it('still takes notes, and the same figures sent back', async () => {
      const id = await bill();
      await money(id, 110);

      const reply = await put(id, { amount: 100, total_amount: 110, status: 'paid', notes: 'thanks' });

      expect(reply.status).toBe(200);
      expect((await invoiceRow(id))!.notes).toBe('thanks');
    });

    it.each(['draft', 'sent', 'cancelled'])('cannot move a paid invoice to %s', async status => {
      const id = await bill();
      await money(id, 110);

      expect((await setStatus(id, status)).status).toBe(400);
      expect((await put(id, { status })).status).toBe(400);
      expect((await invoiceRow(id))!.status).toBe('paid');
    });

    it('cannot return an issued invoice to draft', async () => {
      const id = await bill();

      expect((await setStatus(id, 'draft')).status).toBe(400);
      expect((await put(id, { status: 'draft' })).status).toBe(400);
    });

    it('deletes drafts only; an issued invoice is cancelled instead', async () => {
      const issued = await bill();
      const draft = await invoiceService.createInvoice({ client_id: await aClient('B'), amount: 5 });

      expect((await call('DELETE', `/api/invoices/${issued}`)).status).toBe(400);
      expect((await setStatus(issued, 'cancelled')).status).toBe(200);
      expect((await call('DELETE', `/api/invoices/${issued}`)).status).toBe(400);
      expect((await call('DELETE', `/api/invoices/${draft}`)).status).toBe(200);
      expect(await count('invoices')).toBe(1);
    });

    it('will not delete a draft that has a payment', async () => {
      const id = await bill({ status: 'draft' });
      await money(id, 5);

      expect((await call('DELETE', `/api/invoices/${id}`)).status).toBe(400);
    });

    it.each(['2026-02-30', '2026-13-01'])('rejects the impossible date %s', async day => {
      const id = await bill();

      expect((await put(id, { due_date: day })).status).toBe(400);
      await expect(money(id, 5, { date: day })).rejects.toThrow(/date/i);
    });
  });

  describe('audit trail of the books', () => {
    const trail = async (expected: number) => vi.waitFor(async () => {
      const rows = await auditService.list();
      expect(rows).toHaveLength(expected);
      return rows.reverse().map(row => ({ ...row, details: JSON.parse(row.details ?? 'null') }));
    });

    it('records who changed what, and what it said before', async () => {
      const id = await bill();

      await call('PUT', `/api/invoices/${id}`, { invoiceData: { amount: 90, tax_amount: 9, total_amount: 99 } });
      await call('POST', '/api/payments', {
        paymentData: { date: '2026-03-10', client_name: 'Acme Ltd', invoice_id: id, amount: 9, method: 'check' }
      });
      const payment = (await paymentService.getPaymentsByInvoiceId(id))[0]!;
      await call('DELETE', `/api/payments/${payment.id}`);

      const rows = await trail(3);
      expect(rows.map(row => row.action)).toEqual(['invoice.update', 'payment.create', 'payment.delete']);
      expect(rows[0]).toMatchObject({ target_id: String(id), details: { before: [{ total_amount: 110 }] } });
      expect(rows[2]!.details.before[0]).toMatchObject({ amount: 9, invoice_id: id });
    });

    const spend = (over: Record<string, unknown> = {}) =>
      expenseService.createExpense({ amount: 5000, date: '2026-02-01', category: 'Travel', ...over } as never);

    it('keeps what a bulk delete removed', async () => {
      const ids = [await spend(), await spend({ amount: 700 })];

      expect((await call('POST', '/api/expenses/bulk-delete', { expenseIds: ids })).status).toBe(200);

      const [row] = await trail(1);
      expect(row).toMatchObject({ action: 'expense.delete', details: { before: [{ amount: 5000 }, { amount: 700 }] } });
    });

    it('records a bulk edit as an update, with what each row said before', async () => {
      const id = await spend({ vendor: 'Old vendor' });

      await call('POST', '/api/expenses/bulk-update', { expenseIds: [id], updates: { vendor: 'New vendor' } });

      const [row] = await trail(1);
      expect(row).toMatchObject({
        action: 'expense.update',
        details: { before: [{ vendor: 'Old vendor' }], sent: { updates: { vendor: 'New vendor' } } }
      });
    });

    // As many rows as one request may delete, which is more than one record holds.
    it('loses no earlier values when a bulk delete is too big for one record', async () => {
      const ids: number[] = [];
      for (let n = 0; n < 500; n++) ids.push(await spend({ description: 'x'.repeat(200) }));

      expect(await call('POST', '/api/expenses/bulk-delete', { expenseIds: ids })).toMatchObject({ status: 200 });

      await vi.waitFor(async () => {
        const rows = await auditService.list({ limit: 200 });
        const kept = rows.flatMap(row => (JSON.parse(row.details!) as { before?: { id: number }[] }).before ?? []);
        expect(kept.map(before => before.id).sort((a, b) => a - b)).toEqual(ids);
        expect(rows.every(row => row.details!.length <= 65_535)).toBe(true);
      }, { timeout: 10_000 });
    }, 60_000);

    it('records nothing for a refused change', async () => {
      const id = await bill();

      expect((await call('DELETE', `/api/invoices/${id}`)).status).toBe(400);
      await call('PATCH', `/api/invoices/${id}/status`, { status: 'cancelled' });

      expect((await trail(1))[0]!.action).toBe('invoice.update');
    });

    it('is not pruned with the sign-in records', async () => {
      await auditService.record({ action: 'auth.login', outcome: 'success' });
      await auditService.record({ action: 'invoice.delete', outcome: 'success', targetType: 'invoice' });
      await databaseService.executeQuery('UPDATE audit_log SET occurred_at = ?', [1]);

      await auditService.prune(365);

      expect((await auditService.list()).map(row => row.action)).toEqual(['invoice.delete']);
    });
  });

  describe('report totals', () => {
    const YEAR = ['2026-01-01', '2026-12-31'] as const;
    const profitAndLoss = (method: 'cash' | 'accrual', from: string = YEAR[0], to: string = YEAR[1]) =>
      reportService.generateProfitLossData(from, to, 1, method, undefined, 'monthly');

    const books = async () => {
      const sent = await bill();
      await money(sent, 55);
      await bill({ status: 'draft' });
      await bill({ status: 'cancelled' });
      for (const [amount, status] of [[20, 'approved'], [7, 'pending'], [900, 'rejected']] as const) {
        await databaseService.executeQuery(
          'INSERT INTO expenses (description, amount, date, status) VALUES (?, ?, ?, ?)',
          ['x', amount, '2026-02-02', status]
        );
      }
      return sent;
    };

    it('counts issued invoices and unrejected expenses on the accrual basis', async () => {
      await books();

      const report = await profitAndLoss('accrual');

      expect(report.revenue.total).toBe(100);
      expect(report.expenses.total).toBe(27);
      expect(report.periodColumns.reduce((sum, column) => sum + column.revenue, 0)).toBe(100);
    });

    it('counts money received, when received, without its tax, on the cash basis', async () => {
      await books();

      expect((await profitAndLoss('cash')).revenue.total).toBe(50);
      expect((await profitAndLoss('cash', '2026-02-01', '2026-02-28')).revenue.total).toBe(0);
      expect((await profitAndLoss('cash', '2026-03-01', '2026-03-31')).revenue.total).toBe(50);
    });

    it('still counts an invoice recorded as paid with no payment behind it', async () => {
      const id = await bill({ status: 'paid' });
      await databaseService.executeQuery('UPDATE invoices SET paid_date = ? WHERE id = ?', ['2026-04-05', id]);

      expect((await profitAndLoss('cash', '2026-04-01', '2026-04-30')).revenue.total).toBe(100);
    });

    it.each([
      ['pending'], ['failed']
    ])('keeps that income when a %s payment is added beside it', async status => {
      const id = await bill({ status: 'paid' });
      await databaseService.executeQuery('UPDATE invoices SET paid_date = ? WHERE id = ?', ['2026-04-05', id]);

      await money(id, 10, { status });

      expect((await profitAndLoss('cash', '2026-04-01', '2026-04-30')).revenue.total).toBe(100);
    });

    it.each([['sent', 0], ['overdue', 50]])(
      'splits a part-paid %s invoice between paid and still owed in every report', async (status, overdue) => {
        const id = await bill({ issue_date: '2026-03-01' });
        await money(id, 55);
        await databaseService.executeQuery('UPDATE invoices SET status = ? WHERE id = ?', [status, id]);

        expect((await profitAndLoss('cash')).revenue).toMatchObject({ paid: 50, pending: 50 });
        expect(await reportService.generateInvoiceData(...YEAR))
          .toMatchObject({ paidAmount: 50, pendingAmount: 50, overdueAmount: overdue });
        const clients = await reportService.generateClientData(...YEAR);
        expect(clients).toMatchObject({ totalPaidRevenue: 50, totalPendingRevenue: 50, totalOverdueRevenue: overdue });
        expect(clients.clients[0]).toMatchObject({ paidRevenue: 50, pendingRevenue: 50, overdueRevenue: overdue });
      });

    // The dashboard draws these, so it has to agree with the reports.
    it.each([['cash', 0], ['accrual', 100]])(
      'gives the dashboard the revenue of each day on the %s basis, refunds included', async (accountingMethod, sold) => {
        const id = await bill({ issue_date: '2026-03-01' });
        const payment = await money(id, 110);
        await paymentService.updatePayment(payment, { status: 'refunded', refunded_date: '2026-04-02' });

        const reply = await call('POST', '/api/reports/generate/revenue',
          { startDate: '2026-01-01', endDate: '2026-12-31', accountingMethod });

        expect(reply.status).toBe(200);
        const entries = reply.body.data as Array<{ date: string; amount: number }>;
        const net = entries.reduce((sum, entry) => sum + entry.amount, 0);
        expect(net).toBe((await profitAndLoss(accountingMethod as 'cash' | 'accrual')).revenue.total);
        expect(entries).toContainEqual({ date: '2026-04-02', amount: -100 });
        expect(entries.filter(entry => entry.date === '2026-03-01')).toHaveLength(sold ? 1 : 0);
      });

    it('leaves drafts and cancellations out of the invoice and client totals', async () => {
      await books();

      expect((await reportService.generateInvoiceData(...YEAR)).totalAmount).toBe(100);
      expect((await reportService.generateClientData(...YEAR)).totalRevenue).toBe(100);
      expect((await reportService.generateExpenseData(...YEAR)).totalAmount).toBe(27);
    });
  });

  describe('revenue is what the invoice charges, less its sales tax', () => {
    it('counts shipping charged to the customer on both bases', async () => {
      const id = await bill({ amount: 100, tax_amount: 10, shipping_amount: 15, total_amount: 125 });
      await money(id, 125);

      for (const method of ['accrual', 'cash'] as const) {
        const report = await reportService.generateProfitLossData(
          '2026-01-01', '2026-12-31', 1, method, undefined, 'monthly'
        );
        expect(report.revenue.total).toBe(115);
      }
      expect((await reportService.generateInvoiceData('2026-01-01', '2026-12-31')).totalAmount).toBe(115);
      expect((await reportService.generateClientData('2026-01-01', '2026-12-31')).totalRevenue).toBe(115);
    });
  });

  // Sales tax collected is never counted as income, so paying it over is not a cost.
  describe('sales tax paid to the state', () => {
    const collectAndRemit = async () => {
      const invoice = await bill({ issue_date: '2026-03-01' });
      await money(invoice, 110);
      await expenseService.createExpense({ amount: 10, date: '2026-04-15', category: 'Sales Tax Remitted' } as never);
    };

    it('is not deducted on the tax year summary', async () => {
      await collectAndRemit();

      const report = (await call('POST', '/api/reports/generate/tax-year', { year: 2026, accountingMethod: 'cash' }))
        .body.data as TaxYearReportData;

      expect(report.totalDeductible).toBe(0);
      expect(report.incomeLessExpenses).toBe(100);
      expect(report.notDeductible).toMatchObject({ amount: 10, deductible: 0 });
    });

    it('does not reduce profit', async () => {
      await collectAndRemit();

      const report = await reportService.generateProfitLossData('2026-01-01', '2026-12-31', 1, 'cash');

      expect(report.profit.net).toBe(100);
    });
  });

  describe('what an invoice will accept', () => {
    const post = (invoiceId: number, amount: number) => call('POST', '/api/payments', {
      paymentData: { date: '2026-03-10', client_name: 'Acme Ltd', invoice_id: invoiceId, amount, method: 'check' }
    });
    const status = async (id: number) => (await invoiceService.getInvoiceById(id))!.status;

    it('takes no more than is owed, however many ask at once', async () => {
      const id = await bill();

      const replies = await Promise.all([post(id, 110), post(id, 110), post(id, 110)]);

      expect(replies.map(reply => reply.status).sort()).toEqual([201, 400, 400]);
      expect(await paid(id)).toBe(110);
    });

    it('refuses to raise a payment above what is owed', async () => {
      const id = await bill();
      await post(id, 50);
      const [payment] = await paymentService.getPaymentsByInvoiceId(id);

      expect((await call('PUT', `/api/payments/${payment!.id}`, { paymentData: { amount: 111 } })).status).toBe(400);
      expect((await call('PUT', `/api/payments/${payment!.id}`, { paymentData: { amount: 110 } })).status).toBe(200);
    });

    // Books kept before payments settled invoices: a part of the total would
    // replace the whole of it as this invoice's income.
    it('takes only the whole amount for a paid invoice with no payment on record', async () => {
      const id = await bill();
      await databaseService.executeQuery("UPDATE invoices SET status = 'paid', paid_date = '2026-03-01' WHERE id = ?", [id]);

      expect((await post(id, 1)).status).toBe(400);
      expect((await post(id, 110)).status).toBe(201);
    });

    it('takes no payment once cancelled, and stays cancelled when marked sent', async () => {
      const id = await bill();
      await call('PATCH', `/api/invoices/${id}/status`, { status: 'cancelled' });

      expect((await post(id, 110)).status).toBe(400);
      await call('PATCH', `/api/invoices/${id}/sent`, {});
      expect(await status(id)).toBe('cancelled');
    });

    it('saves nothing from an edit that asks a cancelled invoice to be paid', async () => {
      const id = await bill({ notes: 'before' });
      await call('PATCH', `/api/invoices/${id}/status`, { status: 'cancelled' });

      const reply = await call('PUT', `/api/invoices/${id}`, { invoiceData: { status: 'paid', notes: 'after' } });

      expect(reply.status).toBe(400);
      expect((await invoiceService.getInvoiceById(id))!.notes).toBe('before');
    });
  });

  describe('values the books do not have', () => {
    it('refuses an invoice status that does not exist', async () => {
      await expect(bill({ status: 'refunded' })).rejects.toThrow(/status/i);

      const id = await bill();
      await expect(invoiceService.updateInvoice(id, { status: 'refunded' } as never)).rejects.toThrow(/status/i);
      const reply = await call('PUT', `/api/invoices/${id}`, { invoiceData: { status: 'refunded' } });
      expect(reply.status).toBe(400);
      expect((await invoiceRow(id))!.status).toBe('sent');
    });

    it.each([['2026-02-30'], ['2026-02-01T00:00:00Z']])('refuses %s as a next invoice date', async day => {
      const client = await aClient();

      await expect(aTemplate(client, { next_invoice_date: day })).rejects.toThrow(/date/i);
      const template = await aTemplate(client);
      await expect(templates.updateRecurringTemplate(template, { next_invoice_date: day })).rejects.toThrow(/date/i);
    });
  });

  describe('figures as they are stored', () => {
    it('keeps expenses and payments to the cent', async () => {
      await expenseService.createExpense({ amount: 1.016, date: '2026-02-01' } as never);
      await paymentService.createPayment({ date: '2026-02-01', client_name: 'A', amount: 10.004, method: 'cash' });

      expect((await databaseService.getOne<{ amount: number }>('SELECT amount FROM expenses'))!.amount).toBe(1.02);
      expect((await databaseService.getOne<{ amount: number }>('SELECT amount FROM payments'))!.amount).toBe(10);
    });

    it.each([
      ['a day that does not exist', { date: '2026-02-30' }],
      ['a status nothing reads', { status: 'Rejected' }],
      ['an amount under half a cent', { amount: 0.001 }]
    ])('refuses an expense with %s', async (_name, over) => {
      await expect(expenseService.createExpense({ amount: 5, date: '2026-02-01', ...over } as never)).rejects.toThrow();
      expect(await count('expenses')).toBe(0);
    });

    it.each(['20260615', '2026-06-15T23:00:00-05:00', '2026-02-30'])('refuses an invoice issued on %s', async issue_date => {
      await expect(bill({ issue_date })).rejects.toThrow(/date/i);
    });
  });

  // Nobody is signed in for these, so the log is the only account of them.
  describe('audit trail of automatic changes', () => {
    const entries = async () => (await auditService.list()).reverse()
      .map(row => ({ ...row, details: JSON.parse(row.details ?? 'null') }));

    it('records each payment Stripe books or takes back, once', async () => {
      const id = await bill();
      await deliver('checkout.session.completed', session(id, 'pi_log'), 'evt_log');
      await deliver('payment_intent.succeeded', intentObject(id, 'pi_log'), 'evt_log_intent');
      await deliver('charge.refunded', {
        payment_intent: 'pi_log', amount_refunded: 10000, currency: 'usd'
      }, 'evt_log_refund');

      expect(await entries()).toMatchObject([
        { action: 'payment.create', target_type: 'invoice', target_id: String(id), details: { source: 'stripe', event: 'evt_log' } },
        { action: 'payment.update', target_type: 'invoice', target_id: String(id), details: { source: 'stripe', event: 'evt_log_refund' } }
      ]);
    });

    it('records money returned by a dispute we won as a new payment', async () => {
      const id = await bill();
      await deliver('checkout.session.completed', session(id, 'pi_win'), 'evt_win');
      const dispute = { id: 'dp_win', payment_intent: 'pi_win', amount: 10000, currency: 'usd' };
      await deliver('charge.dispute.funds_withdrawn', dispute, 'evt_lost');
      await deliver('charge.dispute.funds_reinstated', dispute, 'evt_won');

      expect((await entries()).map(entry => entry.action)).toEqual(['payment.create', 'payment.update', 'payment.create']);
    });

    it('records each invoice recurring billing raises', async () => {
      const template = await aTemplate(await aClient());

      await processor.processAllDueTemplates();

      expect(await entries()).toMatchObject([
        { action: 'invoice.create', target_type: 'invoice', details: { source: 'recurring', template } }
      ]);
    });
  });

  describe('a new client', () => {
    it('keeps the tax ID and notes it was created with', async () => {
      const id = await clientService.createClient({ name: 'Ada', tax_id: '12-3456789', notes: 'Pays late' });

      expect(await clientService.getClientById(id)).toMatchObject({ tax_id: '12-3456789', notes: 'Pays late' });
    });
  });

  // A CSV names the invoice by its number; ids differ between installs.
  describe('payments moving by CSV', () => {
    const numberOf = async (id: number) => (await invoiceRow(id))!.invoice_number as string;
    const imported = (row: Record<string, unknown>) => call('POST', '/api/payments/bulk-import', {
      payments: [{ date: '2026-03-10', client_name: 'Acme Ltd', amount: 110, method: 'check', ...row }]
    });

    it('links a payment to the invoice with that number', async () => {
      const id = await bill();

      await imported({ invoice_number: await numberOf(id) });

      expect(await paid(id)).toBe(110);
      expect((await invoiceRow(id))!.status).toBe('paid');
    });

    it('refuses a row naming an invoice that is not there', async () => {
      const reply = await imported({ invoice_number: 'INV-NOPE' });

      expect((reply.body.data as { errors: string[] }).errors[0]).toMatch(/No invoice numbered INV-NOPE/);
      expect(await count('payments')).toBe(0);
    });

    it('lists each payment with its invoice number', async () => {
      const id = await bill();
      await money(id, 10);

      const { payments } = await paymentService.getAllPayments();

      expect(payments[0]).toMatchObject({ invoice_number: await numberOf(id) });
    });
  });

  describe('books closed through a date', () => {
    const close = () => settingsService.saveSetting('company_settings', { booksClosedThrough: '2025-12-31' }, 'company');
    const expense = (date = '2025-05-01') =>
      expenseService.createExpense({ amount: 400, date, category: 'Travel', vendor: 'Rail' } as never);
    const oldSale = async () => {
      const id = await bill({ issue_date: '2025-11-01' });
      await money(id, 110, { date: '2025-11-20' });
      return { id, payment: (await paymentService.getPaymentsByInvoiceId(id))[0]!.id };
    };
    const refused = async (change: Promise<Reply>) => {
      const reply = await change;
      expect(reply.status).toBe(400);
      expect(reply.body.error ?? (reply.body as { message?: string }).message).toMatch(/closed through 2025-12-31/);
    };
    const income = async () =>
      (await reportService.generateProfitLossData('2025-01-01', '2025-12-31', 1, 'cash')).profit.net;

    it('refuses to add, change or remove a closed expense', async () => {
      const id = await expense();
      await close();

      await refused(call('POST', '/api/expenses', { expenseData: { amount: 5, date: '2025-06-01', vendor: 'V', category: 'Travel' } }));
      await refused(call('PUT', `/api/expenses/${id}`, { expenseData: { amount: 4000 } }));
      await refused(call('PUT', `/api/expenses/${id}`, { expenseData: { date: '2026-01-05' } }));
      await refused(call('DELETE', `/api/expenses/${id}`));
      await refused(call('POST', '/api/expenses/bulk-delete', { expenseIds: [id] }));
      await refused(call('POST', '/api/expenses/bulk-update', { expenseIds: [id], updates: { category: 'Rent' } }));
      expect(await count('expenses')).toBe(1);
    });

    it('still allows a change that leaves the figures alone, and the open year', async () => {
      const id = await expense();
      await close();

      expect((await call('PUT', `/api/expenses/${id}`, { expenseData: { notes: 'filed', amount: 400 } })).status).toBe(200);
      await expect(expense('2026-01-01')).resolves.toBeGreaterThan(0);
    });

    it('refuses to move money into, out of or within a closed year', async () => {
      const { payment } = await oldSale();
      await close();

      await refused(call('DELETE', `/api/payments/${payment}`));
      await refused(call('POST', '/api/payments/bulk-delete', { payment_ids: [payment] }));
      await refused(call('PUT', `/api/payments/${payment}`, { paymentData: { amount: 10 } }));
      await refused(call('PUT', `/api/payments/${payment}`, { paymentData: { date: '2026-02-01' } }));
      await refused(call('POST', '/api/payments', {
        paymentData: { date: '2025-12-31', client_name: 'A', amount: 5, method: 'cash' }
      }));
      expect(await income()).toBe(100);
    });

    it('lets money from a closed year be refunded in the open one', async () => {
      const { payment } = await oldSale();
      await close();

      const reply = await call('PUT', `/api/payments/${payment}`, {
        paymentData: { status: 'refunded', refunded_date: '2026-02-01' }
      });

      expect(reply.status).toBe(200);
      expect(await income()).toBe(100);
    });

    it('refuses to cancel, re-price, delete into or issue into a closed year', async () => {
      const issued = await bill({ issue_date: '2025-11-01' });
      const draft = await bill({ issue_date: '2025-12-01', status: 'draft' });
      await close();

      await refused(call('PATCH', `/api/invoices/${issued}/status`, { status: 'cancelled' }));
      await refused(call('PUT', `/api/invoices/${issued}`, { invoiceData: { amount: 1, tax_amount: 0, total_amount: 1 } }));
      await refused(call('PATCH', `/api/invoices/${draft}/sent`, {}));
      await refused(call('PATCH', `/api/invoices/${draft}/status`, { status: 'sent' }));
      await expect(bill({ issue_date: '2025-10-01' })).rejects.toThrow(/closed through/);
      expect((await call('PUT', `/api/invoices/${issued}`, { invoiceData: { notes: 'chased' } })).status).toBe(200);
    });

    // Books kept before payments settled invoices: the receipt replaces the
    // income the invoice already shows for the day it was marked paid.
    it('refuses to move income out of a closed year by adding the missing payment', async () => {
      const id = await bill({ issue_date: '2025-11-01' });
      await databaseService.executeQuery("UPDATE invoices SET status = 'paid', paid_date = '2025-11-20' WHERE id = ?", [id]);
      await close();

      await expect(money(id, 110, { date: '2026-02-01' })).rejects.toThrow(/closed through/);
      await expect(money(id, 110, { date: '2025-11-20' })).resolves.toBeGreaterThan(0);
    });

    const paidWithNoReceipt = async () => {
      const id = await bill({ issue_date: '2025-04-01' });
      await databaseService.executeQuery("UPDATE invoices SET status = 'paid', paid_date = '2025-04-05' WHERE id = ?", [id]);
      return id;
    };

    it.each([
      ['pending'], ['failed']
    ])('allows a %s payment beside closed income, which it leaves alone', async status => {
      const id = await paidWithNoReceipt();
      await close();

      await expect(money(id, 110, { date: '2026-02-01', status })).resolves.toBeGreaterThan(0);
      expect(await income()).toBe(100);
    });

    it.each([
      ['received', {}], ['refunded', { refunded_date: '2026-03-01' }]
    ])('refuses to move closed income by marking a waiting payment %s', async (status, extra) => {
      const id = await paidWithNoReceipt();
      const payment = await money(id, 110, { date: '2026-02-01', status: 'pending' });
      await close();

      await expect(paymentService.updatePayment(payment, { status, ...extra } as never))
        .rejects.toThrow(/closed through/);
      expect(await income()).toBe(100);
    });
  });

  describe('refunding part of a payment', () => {
    const sale = async () => {
      const id = await bill({ amount: 1000, tax_amount: 0, total_amount: 1000, issue_date: '2025-03-01' });
      await money(id, 1000, { date: '2025-03-05' });
      return { id, payment: (await paymentService.getPaymentsByInvoiceId(id))[0]!.id };
    };
    const refund = (payment: number, amount: number, date = '2026-02-01') =>
      call('POST', `/api/payments/${payment}/refund`, { amount, date });
    const revenue = async (year: number, method: 'cash' | 'accrual') =>
      (await reportService.generateProfitLossData(`${year}-01-01`, `${year}-12-31`, 1, method)).revenue.total;

    it('leaves the year it arrived in alone, and takes it out of the year it went back', async () => {
      const { id, payment } = await sale();
      await settingsService.saveSetting('company_settings', { booksClosedThrough: '2025-12-31' }, 'company');

      expect((await refund(payment, 200)).status).toBe(200);

      expect(await revenue(2025, 'cash')).toBe(1000);
      expect(await revenue(2026, 'cash')).toBe(-200);
      expect(await paid(id)).toBe(800);
      expect((await invoiceService.getInvoiceById(id))!.status).not.toBe('paid');
    });

    it('is deducted on the accrual basis in the year it was paid back', async () => {
      const { payment } = await sale();

      await refund(payment, 200);

      expect(await revenue(2025, 'accrual')).toBe(1000);
      expect(await revenue(2026, 'accrual')).toBe(-200);
      const tax = (await call('POST', '/api/reports/generate/tax-year', { year: 2026, accountingMethod: 'accrual' }))
        .body.data as TaxYearReportData;
      expect(tax.income).toMatchObject({ grossReceipts: 0, returns: 200 });
    });

    // Cancelling takes the sale itself out, so deducting the refund too would count it twice.
    it('is not deducted again once the invoice is cancelled', async () => {
      const { id, payment } = await sale();
      await refund(payment, 1000);

      await call('PATCH', `/api/invoices/${id}/status`, { status: 'cancelled' });

      expect(await revenue(2025, 'accrual')).toBe(0);
      expect(await revenue(2026, 'accrual')).toBe(0);
    });

    it.each([
      ['more than was received', 1000.01, '2026-02-01'],
      ['nothing', 0, '2026-02-01'],
      ['a day before the money arrived', 200, '2025-03-04']
    ])('refuses %s', async (_name, amount, date) => {
      const { payment } = await sale();

      expect((await refund(payment, amount, date)).status).toBe(400);
      expect(await count('payments')).toBe(1);
    });

    it('refuses a refund dated inside closed books', async () => {
      const { payment } = await sale();
      await settingsService.saveSetting('company_settings', { booksClosedThrough: '2025-12-31' }, 'company');

      expect((await refund(payment, 200, '2025-12-01')).status).toBe(400);
    });

    it('records what the payment said before', async () => {
      const { payment } = await sale();

      await refund(payment, 200);

      await vi.waitFor(async () => {
        const [row] = await auditService.list();
        expect(row!.action).toBe('payment.update');
        expect(JSON.parse(row!.details!)).toMatchObject({ before: [{ amount: 1000 }] });
      });
    });
  });

  describe('the day money is marked as received', () => {
    const markPaid = (id: number, date: string) => call('PATCH', `/api/invoices/${id}/status`, { status: 'paid', date });

    it('is the day the person gives, not the day it is in UTC', async () => {
      const id = await bill();

      expect((await markPaid(id, '2026-03-09')).status).toBe(200);

      expect((await invoiceRow(id))!.paid_date).toBe('2026-03-09');
      expect((await paymentService.getPaymentsByInvoiceId(id))[0]!.date).toBe('2026-03-09');
    });

    it('cannot be one inside closed books, or one that does not exist', async () => {
      const id = await bill({ issue_date: '2025-11-01' });
      await settingsService.saveSetting('company_settings', { booksClosedThrough: '2025-12-31' }, 'company');

      expect((await markPaid(id, '2025-12-01')).status).toBe(400);
      expect((await markPaid(id, '2026-02-30')).status).toBe(400);
      expect((await invoiceRow(id))!.status).toBe('sent');
      expect(await count('payments')).toBe(0);
    });
  });

  describe('money that is not a sale', () => {
    const transfer = (over: Record<string, unknown> = {}) => paymentService.createPayment({
      date: '2026-03-01', client_name: 'Owner', amount: 5000, method: 'bank_transfer', not_income: true, ...over
    } as never);
    const cash = async () =>
      (await reportService.generateProfitLossData('2026-01-01', '2026-12-31', 1, 'cash')).revenue.total;

    it('is kept but counted as income nowhere', async () => {
      await transfer();

      expect(await cash()).toBe(0);
      expect((await reportService.generateTaxYearData(2026, 'cash')).income.grossReceipts).toBe(0);
      expect(await count('payments')).toBe(1);
    });

    it('can be marked so, and back again', async () => {
      const id = await transfer({ not_income: false });
      expect(await cash()).toBe(5000);

      await paymentService.updatePayment(id, { not_income: true } as never);

      expect(await cash()).toBe(0);
    });

    it('is never money paid against an invoice', async () => {
      const invoiceId = await bill();
      await transfer({ invoice_id: invoiceId, amount: 110 });

      expect(await cash()).toBe(100);
    });

    it('cannot be re-labelled inside closed books', async () => {
      const id = await transfer({ date: '2025-06-01', not_income: false });
      await settingsService.saveSetting('company_settings', { booksClosedThrough: '2025-12-31' }, 'company');

      await expect(paymentService.updatePayment(id, { not_income: true } as never)).rejects.toThrow(/closed through/);
    });
  });

  describe('refunds that are not a smaller sale', () => {
    const accrual = async (year: number) =>
      (await reportService.generateProfitLossData(`${year}-01-01`, `${year}-12-31`, 1, 'accrual')).revenue.total;
    const sale = async () => bill({ amount: 100, tax_amount: 0, total_amount: 100, issue_date: '2025-03-01' });
    const only = async (id: number) => (await paymentService.getPaymentsByInvoiceId(id))[0]!.id;
    const back = (payment: number, amount: number, date: string) =>
      paymentService.refundPayment(payment, { amount, date });

    it('keeps the sale when the money arrives again, as after a dispute that was won', async () => {
      const id = await sale();
      await money(id, 100, { date: '2025-03-05' });
      await back(await only(id), 100, '2025-04-01');
      await money(id, 100, { date: '2026-01-10' });

      expect(await accrual(2025)).toBe(0);
      expect(await accrual(2026)).toBe(100);
    });

    it('does not deduct money that was paid twice and handed back', async () => {
      const id = await sale();
      await money(id, 100, { date: '2025-03-05' });
      await paymentService.createPayment(
        { date: '2025-03-06', client_name: 'Acme Ltd', invoice_id: id, amount: 100, method: 'stripe' } as never,
        { alreadyTaken: true }
      );
      await back(await only(id), 100, '2025-04-01');

      expect(await accrual(2025)).toBe(100);
    });

    it('will not let a closed accrual year change by deleting a same-day receipt and refund', async () => {
      const id = await sale();
      await money(id, 100, { date: '2025-06-01' });
      const payment = await only(id);
      await back(payment, 100, '2025-06-01');
      await settingsService.saveSetting('company_settings', { booksClosedThrough: '2025-12-31' }, 'company');

      await expect(paymentService.deletePayment(payment)).rejects.toThrow(/books are closed/);
    });

    it('cannot refund the same money twice at once', async () => {
      const id = await sale();
      await money(id, 100, { date: '2025-03-05' });
      const payment = await only(id);

      await Promise.allSettled([back(payment, 60, '2025-04-01'), back(payment, 60, '2025-04-01')]);

      const rows = await paymentService.getPaymentsByInvoiceId(id);
      expect(rows.reduce((sum, row) => sum + Number(row.amount), 0)).toBe(100);
    });

    it('leaves a Stripe receipt to be refunded in Stripe, so it is not booked twice', async () => {
      const id = await sale();
      await deliver('checkout.session.completed', session(id, 'pi_manual'), 'evt_manual');

      const reply = await call('POST', `/api/payments/${await only(id)}/refund`, { amount: 40, date: '2099-01-01' });

      expect(reply.status).toBe(400);
      expect(await paid(id)).toBe(100);
    });

    it('books a receipt and "mark paid" arriving together only up to what is owed', async () => {
      const id = await sale();

      await Promise.allSettled([money(id, 40), invoiceService.updateInvoiceStatus(id, 'paid', '2026-03-10')]);

      expect(await paid(id)).toBe(100);
    });

    it('dates money marked paid from the edit form by the day the browser sends', async () => {
      const id = await sale();

      await invoiceService.updateInvoice(id, { status: 'paid', paid_date: '2025-12-31' });

      expect((await paymentService.getPaymentsByInvoiceId(id))[0]!.date).toBe('2025-12-31');
    });
  });

  describe('tax year', () => {
    const summary = async (accountingMethod: 'cash' | 'accrual', year = 2026) => {
      const reply = await call('POST', '/api/reports/generate/tax-year', { year, accountingMethod });
      expect(reply.status).toBe(200);
      return reply.body.data as TaxYearReportData;
    };

    const books = async () => {
      const client = await aClient();
      const invoice = await invoiceService.createInvoice({
        client_id: client, amount: 100, tax_amount: 10, total_amount: 110,
        status: 'sent', issue_date: '2026-03-01'
      } as never);
      const payment = await money(invoice, 110, { reference: 'chk 9' });
      await expenseService.createExpense({ amount: 40, date: '2026-02-01', category: 'Meals', vendor: 'Cafe' } as never);
      await expenseService.createExpense({ amount: 7, date: '2025-12-31', category: 'Meals' } as never);
      return { invoice, payment };
    };

    it('reports the money received, with the invoice and reference behind it', async () => {
      await books();

      const report = await summary('cash');

      expect(report.income).toEqual({ grossReceipts: 100, returns: 0, net: 100, salesTax: 10 });
      expect(report.lines).toMatchObject([{ line: '24b', amount: 40, deductible: 20, withoutReceipt: 1 }]);
      expect(report.incomeLessExpenses).toBe(80);
      expect(report.transactions).toMatchObject([
        { date: '2026-02-01', party: 'Cafe', receipts: 0 },
        { date: '2026-03-10', party: 'Acme Ltd', amount: 110, counted: 100 }
      ]);
      expect(report.transactions[1]!.reference).toMatch(/^\S+ chk 9$/);
    });

    // "Other expenses" moves between 27a and 27b from one year's form to the next.
    it.each([[2023, '27b'], [2024, '27a'], [2025, '27a'], [2026, '27b']])(
      'numbers other expenses as the %i form does', async (year, line) => {
        await expenseService.createExpense({ amount: 9, date: `${year}-05-01`, category: 'Other' } as never);

        const report = await summary('cash', year);

        expect(report.lines).toMatchObject([{ line, label: 'Other expenses' }]);
        expect(report.transactions[0]!.line).toBe(line);
      });

    // Line numbers and the meals limit were different before.
    it('is not offered for years before 2023', async () => {
      expect((await call('POST', '/api/reports/generate/tax-year', { year: 2022, accountingMethod: 'cash' })).status).toBe(400);
    });

    it.each([["Owner's Draw / Personal"], ['Income Tax Payment']])(
      'keeps %s out of deductions and out of profit', async category => {
        const reply = await call('POST', '/api/expenses', {
          expenseData: { amount: 500, date: '2026-04-15', vendor: 'Self', category }
        });
        expect(reply.status).toBeLessThan(300);

        const report = await summary('cash');

        expect(report.notDeductible).toMatchObject({ amount: 500, categories: [{ category }] });
        expect(report.totalDeductible).toBe(0);
        expect((await reportService.generateProfitLossData('2026-01-01', '2026-12-31', 1, 'cash')).expenses.total).toBe(0);
      });

    it('says how money was received and names the receipts behind each expense', async () => {
      await books();
      const [expenseRow] = await databaseService.getMany<{ id: number }>("SELECT id FROM expenses WHERE vendor = 'Cafe'");
      await receiptService.add(expenseRow!.id, { originalname: 'lunch.pdf', buffer: Buffer.from('%PDF-1.4 lunch') });

      const rows = (await summary('cash')).transactions;

      expect(rows[0]).toMatchObject({ party: 'Cafe', receipts: 1, receipt_files: ['lunch.pdf'], payment_method: '' });
      expect(rows[1]).toMatchObject({ party: 'Acme Ltd', payment_method: 'check', receipt_files: [] });
    });

    it('counts a refund as a return in the year the money went back', async () => {
      const { payment } = await books();
      await paymentService.updatePayment(payment, { status: 'refunded', refunded_date: '2027-01-05' });

      expect((await summary('cash')).income).toMatchObject({ grossReceipts: 100, returns: 0 });
      expect((await summary('cash', 2027)).income).toMatchObject({ grossReceipts: 0, returns: 100, net: -100 });
    });

    it('reports what was billed on the accrual method', async () => {
      await books();

      const report = await summary('accrual');

      expect(report.income).toEqual({ grossReceipts: 100, returns: 0, net: 100, salesTax: 10 });
      expect(report.transactions[1]).toMatchObject({ date: '2026-03-01', party: 'Acme Ltd' });
    });

    it('agrees with the profit and loss report on income', async () => {
      await books();

      const pl = await reportService.generateProfitLossData('2026-01-01', '2026-12-31', 1, 'cash');

      expect((await summary('cash')).income.net).toBe(pl.revenue.total);
    });

    it.each([
      ['no year', { accountingMethod: 'cash' }],
      ['a year that is not one', { year: 26, accountingMethod: 'cash' }],
      ['no accounting method', { year: 2026 }]
    ])('refuses %s', async (_name, body) => {
      expect((await call('POST', '/api/reports/generate/tax-year', body)).status).toBe(400);
    });
  });

  describe('refunds', () => {
    const cash = async (from: string, to: string): Promise<number> =>
      (await reportService.generateProfitLossData(from, to, 1, 'cash', undefined, 'monthly')).revenue.total;
    const MARCH = ['2026-03-01', '2026-03-31'] as const;
    const APRIL = ['2026-04-01', '2026-04-30'] as const;
    const refundedDate = async (id: number) => (await paymentService.getPaymentById(id))!.refunded_date;

    const received = async (): Promise<number> => money(await bill(), 110, { date: '2026-03-10' });

    it('takes the money out in the period it went back, not the period it came in', async () => {
      const payment = await received();

      await paymentService.updatePayment(payment, { status: 'refunded', refunded_date: '2026-04-05' });

      expect(await cash(...MARCH)).toBe(100);
      expect(await cash(...APRIL)).toBe(-100);
      expect(await cash('2026-01-01', '2026-12-31')).toBe(0);
    });

    it.each([
      ['edited', (id: number) => paymentService.updatePayment(id, { status: 'refunded' })],
      ['set', (id: number) => paymentService.updatePaymentStatus(id, 'refunded')]
    ])('dates a refund today when the status is %s without a date', async (_name, refund) => {
      const payment = await received();

      await refund(payment);

      // No time zone saved, so the server's own day, not UTC's.
      expect(await refundedDate(payment)).toBe(new Date().toLocaleDateString('en-CA'));
    });

    it('refuses a refund with no day, when the money never counted as received', async () => {
      const invoice = await bill();

      await expect(money(invoice, 10, { status: 'refunded' })).rejects.toThrow(/refund date/i);

      const pending = await money(invoice, 10, { status: 'pending' });
      await expect(paymentService.updatePaymentStatus(pending, 'refunded')).rejects.toThrow(/refund date/i);
    });

    it('still lets an old refund without a day be edited', async () => {
      const payment = await received();
      await databaseService.executeQuery("UPDATE payments SET status = 'refunded' WHERE id = ?", [payment]);

      await paymentService.updatePayment(payment, { status: 'refunded', description: 'returned' });

      expect(await refundedDate(payment)).toBeNull();
    });

    it('forgets the refund day when the payment stops being refunded', async () => {
      const payment = await received();
      await paymentService.updatePayment(payment, { status: 'refunded', refunded_date: '2026-04-05' });

      await paymentService.updatePaymentStatus(payment, 'received');

      expect(await refundedDate(payment)).toBeNull();
      expect(await cash(...APRIL)).toBe(0);
    });

    it('keeps the refund day when the refunded payment is edited again', async () => {
      const payment = await received();
      await paymentService.updatePayment(payment, { status: 'refunded', refunded_date: '2026-04-05' });

      await paymentService.updatePayment(payment, { status: 'refunded', description: 'returned' });

      expect(await refundedDate(payment)).toBe('2026-04-05');
    });

    it('refuses a refund dated before the money arrived', async () => {
      const payment = await received();

      await expect(paymentService.updatePayment(payment, { status: 'refunded', refunded_date: '2026-03-01' }))
        .rejects.toThrow('before the payment');
    });

    it('accepts a refund of a Stripe payment through the API', async () => {
      const payment = await money(await bill(), 110, { method: 'stripe' });

      const reply = await call('PUT', `/api/payments/${payment}`, {
        paymentData: { method: 'stripe', status: 'refunded', refunded_date: '2026-04-05' }
      });
      const impossible = await call('PUT', `/api/payments/${payment}`, {
        paymentData: { refunded_date: '2026-02-30' }
      });

      expect(reply.status).toBe(200);
      expect(impossible.status).toBe(400);
    });
  });

  describe('upgrading books kept before payments settled invoices', () => {
    /** Forget that these ran, as an install from an earlier release has. */
    const upgrade = async (): Promise<void> => {
      await databaseService.executeQuery("DELETE FROM migrations WHERE id IN ('019', '020')");
      await applyDataRepairsAndMarkMigrationsApplied(activeDatabase());
    };
    /** A payment row written without settling its invoice. */
    const oldPayment = (invoiceId: number, amount: number, date: string) =>
      databaseService.executeQuery(
        `INSERT INTO payments (client_name, invoice_id, amount, method, status, date)
         VALUES ('Acme Ltd', ?, ?, 'check', 'received', ?)`,
        [invoiceId, amount, date]
      );
    const logged = (): string => vi.mocked(console.warn).mock.calls.map(args => args.join(' ')).join('\n');

    it('marks a fully paid invoice paid on the day of its last payment', async () => {
      const id = await bill();
      await oldPayment(id, 60, '2026-03-10');
      await oldPayment(id, 50, '2026-03-20');
      const part = await bill();
      await oldPayment(part, 60, '2026-03-10');
      const cancelled = await bill({ status: 'cancelled' });
      await oldPayment(cancelled, 110, '2026-03-10');

      await upgrade();

      expect(await invoiceRow(id)).toMatchObject({ status: 'paid', paid_date: '2026-03-20' });
      expect((await invoiceRow(part))!.status).toBe('sent');
      expect((await invoiceRow(cancelled))!.status).toBe('cancelled');
    });

    it('names an overpaid invoice without removing any payment', async () => {
      const id = await bill({ invoice_number: 'INV-TWICE' });
      await oldPayment(id, 110, '2026-03-10');
      await oldPayment(id, 110, '2026-03-10');

      await upgrade();

      expect(logged()).toContain((await invoiceRow(id))!.invoice_number as string);
      expect(await count('payments')).toBe(2);
    });

    it('forgets a link that charges the full total of a part-paid invoice, and names it', async () => {
      const id = await bill();
      await oldPayment(id, 60, '2026-03-10');
      await databaseService.executeQuery(
        "UPDATE invoices SET stripe_payment_link_id = 'plink_old', stripe_payment_link_url = 'u' WHERE id = ?", [id]
      );

      await upgrade();

      expect((await invoiceRow(id))!.stripe_payment_link_id).toBeNull();
      expect(logged()).toContain('plink_old');
    });

    it('adds the refund day column to an existing database', async () => {
      await databaseService.executeQuery('ALTER TABLE payments DROP COLUMN refunded_date');

      await upgrade();

      expect(await activeDatabase().dialect.columnsOf(activeDatabase(), 'payments')).toContain('refunded_date');
    });
  });

  it('dates each caught-up recurring invoice by the period it bills', async () => {
    await aTemplate(await aClient(), { next_invoice_date: '2026-01-31' });

    await processor.processAllDueTemplates();

    const row = await databaseService.getOne<{ issue_date: string; recurring_period_date: string }>(
      'SELECT issue_date, recurring_period_date FROM invoices'
    );
    expect(row!.issue_date).toBe(row!.recurring_period_date);
  });

  describe('numbering', () => {
    it('lets a manual invoice follow a recurring one', async () => {
      const client = await aClient();
      await anInvoice(client);
      await aTemplate(client);
      await processor.processAllDueTemplates();

      await expect(anInvoice(client)).resolves.toBeGreaterThan(0);
      expect(await count('invoices')).toBe(3);
    });

    it('recovers when rows already sit above the counter', async () => {
      const client = await aClient();
      const id = await anInvoice(client);
      await databaseService.executeQuery('UPDATE counters SET value = 0 WHERE name = ?', ['invoices']);

      await expect(anInvoice(client)).resolves.toBeGreaterThan(id);
    });

    it('gives concurrent creates distinct ids and numbers', async () => {
      const client = await aClient();

      const ids = await Promise.all(Array.from({ length: 12 }, () => anInvoice(client)));

      expect(new Set(ids).size).toBe(12);
    });

    it('hands every concurrent caller of a new counter its own value', async () => {
      for (let round = 0; round < 25; round++) {
        const values = await Promise.all(
          Array.from({ length: 8 }, () => databaseService.getNextSequence(`counter_${round}`))
        );

        expect(values.sort((a, b) => a - b)).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
      }
    });

    it('uses the saved invoice number prefix', async () => {
      await settingsService.saveMultipleSettings({
        invoice_number_settings: { value: { prefix: 'SB' }, category: 'general' }
      });

      await expect(invoiceNumberService.generateInvoiceNumber()).resolves.toMatch(/^SB-/);
    });
  });

  describe('concurrent settings saves', () => {
    it('all succeed when they write the same keys in different orders', async () => {
      const keys = ['a', 'b', 'c', 'd', 'e', 'f'];
      const save = (order: string[]) => settingsService.saveMultipleSettings(
        Object.fromEntries(order.map(key => [key, { value: 'x', category: 'general' }]))
      );

      for (let round = 0; round < 20; round++) {
        await Promise.all([save(keys), save([...keys].reverse()), save(keys)]);
      }

      expect(await count('settings')).toBe(keys.length);
    });
  });

  describe('public invoice', () => {
    it('carries the saved company details, formats and template', async () => {
      await settingsService.saveMultipleSettings({
        company_settings: { value: { companyName: 'Mine' }, category: 'company' },
        currency_format_settings: { value: { currency: 'EUR' }, category: 'general' },
        date_time_settings: { value: { dateFormat: 'DD/MM/YYYY', timeFormat: '24-hour' }, category: 'general' },
        invoice_template: { value: 'classic-white', category: 'appearance' }
      });
      const id = await anInvoice(await aClient());
      const { token } = await invoiceService.generatePublicInvoiceToken(id, 'https://books.example.com');

      const shown = await invoiceService.getPublicInvoiceById(id, token);

      expect(shown.companySettings).toEqual({ companyName: 'Mine' });
      expect(shown.invoiceTemplate).toBe('classic-white');
      expect(shown.currencySettings).toEqual({ currency: 'EUR' });
      expect(shown.dateTimeSettings).toEqual({ dateFormat: 'DD/MM/YYYY', timeFormat: '24-hour' });
    });

    const opens = async (id: number, token: string) =>
      invoiceService.getPublicInvoiceById(id, token).then(() => true, () => false);

    it('stops opening once its links are revoked, and a new link works', async () => {
      const client = await aClient();
      const id = await anInvoice(client);
      const other = await anInvoice(client);
      const link = async (invoice: number) =>
        (await invoiceService.generatePublicInvoiceToken(invoice, 'https://books.example.com')).token;
      const [first, second, untouched] = [await link(id), await link(id), await link(other)];
      expect(await opens(id, first)).toBe(true);

      await invoiceService.revokePublicLinks(id);

      expect(await opens(id, first)).toBe(false);
      expect(await opens(id, second)).toBe(false);
      expect(await opens(other, untouched)).toBe(true);
      expect(await opens(id, await link(id))).toBe(true);
    });

    it('keeps opening a link sent before links could be revoked, until they are', async () => {
      const id = await anInvoice(await aClient());
      const old = jwt.sign({ invoiceId: id, type: 'public_invoice' }, authConfig.jwtSecret, { expiresIn: '30d' });
      expect(await opens(id, old)).toBe(true);

      await invoiceService.revokePublicLinks(id);

      expect(await opens(id, old)).toBe(false);
    });

    it('refuses to revoke the links of an invoice that does not exist', async () => {
      await expect(invoiceService.revokePublicLinks(987654)).rejects.toThrow('Invoice not found');
    });
  });

  describe('recurring billing', () => {
    it.each([['net_15', 15], ['net_60', 60], ['net_90', 90], ['Net 45', 45]])(
      'dates %s correctly',
      async (terms, days) => {
        const client = await aClient();
        await aTemplate(client, { payment_terms: terms });
        await processor.processAllDueTemplates();

        const row = await databaseService.getOne<{ issue_date: string; due_date: string }>(
          'SELECT issue_date, due_date FROM invoices'
        );
        expect((Date.parse(row!.due_date) - Date.parse(row!.issue_date)) / 86_400_000).toBe(days);
      }
    );

    it('takes no number for a custom template already billed for its date', async () => {
      const client = await aClient();
      await aTemplate(client, { frequency: 'custom' });
      await processor.processAllDueTemplates();
      const taken = await counter('invoice_counter');

      const again = await processor.processAllDueTemplates();

      expect(again).toEqual({ created: 0, skipped: 1, errors: [] });
      expect(await counter('invoice_counter')).toBe(taken);
    });

    it('keeps a month-end schedule on month ends', async () => {
      const client = await aClient();
      const template = await aTemplate(client);

      for (let run = 0; run < 4; run++) await processor.processAllDueTemplates();

      expect(await periods(template)).toEqual(['2026-01-31', '2026-02-28', '2026-03-31', '2026-04-30']);
    });

    it('returns to the 30th after February', async () => {
      const client = await aClient();
      const template = await aTemplate(client, { next_invoice_date: '2026-01-30' });

      for (let run = 0; run < 3; run++) await processor.processAllDueTemplates();

      expect(await periods(template)).toEqual(['2026-01-30', '2026-02-28', '2026-03-30']);
    });

    it('refuses to delete a client who has an active template', async () => {
      const client = await aClient();
      await aTemplate(client);

      await expect(clientService.deleteClient(client)).rejects.toThrow(/recurring/i);
      expect(await count('recurring_invoice_templates')).toBe(1);
    });

    it('does not bill a soft-deleted client', async () => {
      const client = await aClient();
      const template = await aTemplate(client);
      await databaseService.executeQuery(
        `UPDATE clients SET deleted_at = ${databaseService.dialect.now()} WHERE id = ?`, [client]
      );

      await expect(processor.processAllDueTemplates()).resolves.toMatchObject({ created: 0 });
      await expect(processor.processSingleTemplate(template)).resolves.toMatchObject({ success: false });
      expect(await count('invoices')).toBe(0);
    });
  });

  describe('stripe', () => {
    it('books a recurring invoice payment under the client name', async () => {
      const client = await aClient('Globex');
      await aTemplate(client);
      await processor.processAllDueTemplates();
      const invoice = await databaseService.getOne<{ id: number }>('SELECT id FROM invoices');

      await deliver('checkout.session.completed', session(invoice!.id, 'pi_1'), 'evt_1');

      const payment = await databaseService.getOne<{ client_name: string }>('SELECT client_name FROM payments');
      expect(payment!.client_name).toBe('Globex');
    });

    it('books the payment on retry after a failed delivery', async () => {
      const id = await anInvoice(await aClient());
      const failing = vi.spyOn(paymentService, 'createPayment').mockRejectedValueOnce(new Error('disk full'));

      await expect(deliver('checkout.session.completed', session(id, 'pi_1'), 'evt_1')).rejects.toThrow('disk full');
      failing.mockRestore();
      await deliver('checkout.session.completed', session(id, 'pi_1'), 'evt_1');

      expect(await count('payments')).toBe(1);
      expect((await invoiceRow(id))!.status).toBe('paid');
    });

    it('books one payment for the two events of one checkout', async () => {
      const id = await anInvoice(await aClient());

      await deliver('checkout.session.completed', session(id, 'pi_1'), 'evt_1');
      await deliver('payment_intent.succeeded', intentObject(id, 'pi_1'), 'evt_2');

      expect(await count('payments')).toBe(1);
    });

    it('records a genuine second charge on the same invoice', async () => {
      const id = await anInvoice(await aClient());

      await deliver('checkout.session.completed', session(id, 'pi_1'), 'evt_1');
      await deliver('checkout.session.completed', session(id, 'pi_2'), 'evt_2');

      expect(await count('payments')).toBe(2);
    });

    it('limits a link to one payment', async () => {
      const id = await anInvoice(await aClient());

      await stripeService.createPaymentLinkForInvoice(id);

      expect(stripeApi.paymentLinks.create.mock.calls[0]![0].restrictions)
        .toEqual({ completed_sessions: { limit: 1 } });
    });

    it('charges only what is still owed', async () => {
      const id = await bill();
      await money(id, 60);

      await stripeService.createPaymentLinkForInvoice(id);

      expect(stripeApi.prices.create.mock.calls[0]![0].unit_amount).toBe(5000);
    });

    it.each([
      ['a part payment arrives', async (id: number) => { await money(id, 40); }],
      ['a part payment is removed', async (id: number) => {
        const payment = await money(id, 40);
        await databaseService.executeQuery(
          "UPDATE invoices SET stripe_payment_link_id = 'plink_1' WHERE id = ?", [id]
        );
        stripeApi.paymentLinks.update.mockClear();
        await paymentService.deletePayment(payment);
      }]
    ])('retires the link when %s', async (_name, change) => {
      const id = await bill();
      await stripeService.createPaymentLinkForInvoice(id);

      await change(id);

      expect(stripeApi.paymentLinks.update).toHaveBeenCalledWith('plink_1', { active: false });
      expect((await invoiceRow(id))!.stripe_payment_link_id).toBeNull();
    });

    it('keeps the link when an edit leaves the money as it was', async () => {
      const id = await bill();
      const payment = await money(id, 40);
      await stripeService.createPaymentLinkForInvoice(id);

      await paymentService.updatePayment(payment, { amount: 40, status: 'received', description: 'deposit' });

      expect((await invoiceRow(id))!.stripe_payment_link_id).toBe('plink_1');
    });

    const retired = async (id: number) => {
      expect(stripeApi.paymentLinks.update).toHaveBeenCalledWith('plink_1', { active: false });
      expect((await invoiceRow(id))!.stripe_payment_link_id).toBeNull();
    };

    const linked = async () => {
      const id = await anInvoice(await aClient());
      await stripeService.createPaymentLinkForInvoice(id);
      return id;
    };

    it('retires the link when the amount changes', async () => {
      const id = await linked();

      await invoiceService.updateInvoice(id, { amount: 250, total_amount: 250 });

      await retired(id);
    });

    it('keeps the link when an edit leaves the amount alone', async () => {
      const id = await linked();

      await invoiceService.updateInvoice(id, { amount: 100, total_amount: 100, notes: 'hi' });

      expect((await invoiceRow(id))!.stripe_payment_link_id).toBe('plink_1');
    });

    it('retires the link when Stripe reports payment', async () => {
      const id = await linked();

      await deliver('checkout.session.completed', session(id, 'pi_1'), 'evt_1');

      await retired(id);
    });

    it('retires the link when the invoice is marked paid by hand', async () => {
      const id = await linked();

      await invoiceService.updateInvoiceStatus(id, 'paid');

      await retired(id);
    });

    it('retires the link when a draft is deleted', async () => {
      const id = await linked();
      // Only a draft can be deleted, and a link can be made for one.
      await databaseService.executeQuery("UPDATE invoices SET status = 'draft' WHERE id = ?", [id]);

      await invoiceService.deleteInvoice(id);

      expect(stripeApi.paymentLinks.update).toHaveBeenCalledWith('plink_1', { active: false });
    });

    it('still saves the invoice when Stripe cannot be reached', async () => {
      const id = await linked();
      stripeApi.paymentLinks.update.mockRejectedValue(new Error('offline'));

      await invoiceService.updateInvoice(id, { amount: 250 });

      expect((await invoiceRow(id))!.total_amount).toBe(250);
      expect((await invoiceRow(id))!.stripe_payment_link_id).toBeNull();
    });
  });

  describe('invoices', () => {
    it('leaves a paid invoice paid when it is emailed again', async () => {
      const id = await anInvoice(await aClient());
      await invoiceService.updateInvoiceStatus(id, 'paid');

      await invoiceService.markInvoiceAsSent(id);

      expect((await invoiceRow(id))!.status).toBe('paid');
    });

    it('searches by invoice number and client name', async () => {
      const wanted = await anInvoice(await aClient('Initech'));
      await anInvoice(await aClient('Umbrella'));

      const reply = await call('GET', '/api/invoices?search=init');

      const data = reply.body.data as { invoices: { id: number }[]; pagination: { total: number } };
      expect(data.invoices.map(invoice => invoice.id)).toEqual([wanted]);
      expect(data.pagination.total).toBe(1);
    });
  });

  describe('lists without a limit', () => {
    it('returns every client, invoice, expense and payment', async () => {
      let client = 0;
      for (let i = 0; i < 101; i++) client = await aClient(`Client ${i}`);
      for (let i = 0; i < 51; i++) {
        await anInvoice(client);
        await expenseService.createExpense({ amount: 1, date: '2026-01-01' } as never);
        await paymentService.createPayment({ date: '2026-01-01', client_name: 'A', amount: 1, method: 'cash' });
      }

      const data = async (path: string) => (await call('GET', path)).body.data as never;

      expect((await data('/api/clients') as unknown[]).length).toBe(101);
      expect((await data('/api/invoices') as { invoices: unknown[] }).invoices.length).toBe(51);
      expect((await data('/api/expenses') as { data: unknown[] }).data.length).toBe(51);
      expect((await data('/api/payments') as { payments: unknown[] }).payments.length).toBe(51);
      expect((await data('/api/invoices?limit=5') as { invoices: unknown[] }).invoices.length).toBe(5);
    }, 60_000);
  });

  describe('expenses', () => {
    const anExpense = () =>
      expenseService.createExpense({ amount: 5, date: '2026-01-01', category: 'Office' } as never);

    it('saves an expense with no description', async () => {
      await expect(anExpense()).resolves.toBeGreaterThan(0);
    });

    it('bulk deletes the chosen expenses', async () => {
      const ids = [await anExpense(), await anExpense()];
      await anExpense();

      const reply = await call('POST', '/api/expenses/bulk-delete', { expenseIds: ids });

      expect(reply.body).toMatchObject({ success: true, data: { deleted_count: 2 } });
      expect(await count('expenses')).toBe(1);
    });

    it.each([['category', 'Travel'], ['vendor', "O'Brien & Sons"]])('bulk updates the %s', async (field, value) => {
      const ids = [await anExpense(), await anExpense()];

      const reply = await call('POST', '/api/expenses/bulk-update', { expenseIds: ids, updates: { [field]: value } });

      expect(reply.body).toMatchObject({ success: true, data: { changes: 2 } });
      const rows = await databaseService.getMany<Record<string, unknown>>('SELECT * FROM expenses');
      expect(rows.map(row => row[field])).toEqual([value, value]);
    });

    it.each([
      [{ expenseIds: [] }],
      [{ expenseIds: ['1'] }],
      [{ expenseIds: [999999] }]
    ])('rejects a bulk delete of %j', async body => {
      expect((await call('POST', '/api/expenses/bulk-delete', body)).status).toBe(400);
    });

    it('rejects a bulk update of any other field', async () => {
      const id = await anExpense();

      const reply = await call('POST', '/api/expenses/bulk-update', { expenseIds: [id], updates: { amount: 0 } });

      expect(reply.status).toBe(400);
    });
  });

  describe('clients', () => {
    it('lets a deleted client\'s email be used again', async () => {
      await settingsService.saveMultipleSettings({
        clients_soft_delete_enabled: { value: true, category: 'data' }
      });
      const first = await clientService.createClient({ name: 'Old', email: 'a@example.com' });
      await clientService.deleteClient(first);

      await expect(clientService.createClient({ name: 'New', email: 'a@example.com' })).resolves.not.toBe(first);
    });
  });

  describe('invoice numbers already in use', () => {
    const takeNext = async () => {
      const number = await invoiceNumberService.getNextInvoiceNumber();
      await invoiceService.createInvoice({
        client_id: await aClient('Typed'), amount: 1, invoice_number: number
      });
      return number;
    };

    it('are stepped over, so recurring billing carries on', async () => {
      const taken = await takeNext();
      const id = await aTemplate(await aClient());

      const result = await processor.processSingleTemplate(id);

      expect(result).toMatchObject({ success: true });
      expect((await invoiceRow(result.invoiceId!))!.invoice_number).not.toBe(taken);
    });

    it('are never previewed', async () => {
      const taken = await takeNext();

      expect(await invoiceNumberService.getNextInvoiceNumber()).not.toBe(taken);
    });

    it('a template that cannot be billed is named in the log', async () => {
      const id = await aTemplate(await aClient(), { next_invoice_date: '2026-01-01' });
      const failing = vi.spyOn(invoiceNumberService, 'generateInvoiceNumber')
        .mockRejectedValue(new Error('counter unavailable'));

      await processor.processAllDueTemplates();
      failing.mockRestore();

      expect(console.error).toHaveBeenCalledWith(expect.stringContaining(`Template ID ${id}: counter unavailable`));
    });
  });

  describe('invoice totals', () => {
    const figures = async (id: number) => {
      const row = (await invoiceRow(id))!;
      return [row.amount, row.tax_amount, row.shipping_amount, row.total_amount].map(Number);
    };

    it('includes tax and shipping when no total is sent', async () => {
      const id = await invoiceService.createInvoice({
        client_id: await aClient(), amount: 100, tax_amount: 8, shipping_amount: 5
      });

      expect(await figures(id)).toEqual([100, 8, 5, 113]);
    });

    it('are stored to the cent', async () => {
      const id = await invoiceService.createInvoice({
        client_id: await aClient(), amount: 33.333333, tax_amount: 2.6666666, total_amount: 35.9999996
      });

      expect(await figures(id)).toEqual([33.33, 2.67, 0, 36]);
    });

    it('are refused when they do not add up', async () => {
      const client = await aClient();

      await expect(invoiceService.createInvoice({
        client_id: client, amount: 100, tax_amount: 8, total_amount: 100
      })).rejects.toThrow(/total/i);

      const id = await anInvoice(client);
      await expect(invoiceService.updateInvoice(id, { total_amount: 500 })).rejects.toThrow(/total/i);
      expect(await figures(id)).toEqual([100, 0, 0, 100]);
    });

    it('are refused when the line items do not add up to the subtotal', async () => {
      await expect(invoiceService.createInvoice({
        client_id: await aClient(), amount: 100,
        line_items: JSON.stringify([{ description: 'a', quantity: 1, unit_price: 40, total: 40 }])
      })).rejects.toThrow(/line items/i);
    });

    it('follow a changed subtotal', async () => {
      const id = await invoiceService.createInvoice({
        client_id: await aClient(), amount: 100, tax_amount: 8
      });

      await invoiceService.updateInvoice(id, { amount: 200 });

      expect(await figures(id)).toEqual([200, 8, 0, 208]);
    });

    it('cannot be negative', async () => {
      await expect(invoiceService.createInvoice({
        client_id: await aClient(), amount: 100, tax_amount: -8, total_amount: 92
      })).rejects.toThrow(/negative|valid/i);
    });
  });

  describe('money taken back by Stripe', () => {
    const paidByStripe = async () => {
      const invoice = await anInvoice(await aClient());
      await deliver('payment_intent.succeeded', intentObject(invoice, 'pi_1'), 'evt_paid');
      return invoice;
    };
    const rows = async (invoiceId: number) =>
      (await paymentService.getPaymentsByInvoiceId(invoiceId))
        .map(payment => `${payment.status}:${Number(payment.amount)}`)
        .sort();
    const refund = (cents: number, eventId: string) =>
      deliver('charge.refunded', {
        id: 'ch_1', payment_intent: 'pi_1', amount_refunded: cents, currency: 'usd'
      }, eventId);
    const dispute = (type: string, eventId: string) =>
      deliver(type, { id: 'dp_1', payment_intent: 'pi_1', amount: 10000, currency: 'usd' }, eventId);

    it('reopens the invoice after a full refund', async () => {
      const invoice = await paidByStripe();

      await refund(10000, 'evt_refund');

      expect(await rows(invoice)).toEqual(['refunded:100']);
      expect(await invoiceRow(invoice)).toMatchObject({ status: 'sent', paid_date: null });
      const [payment] = await paymentService.getPaymentsByInvoiceId(invoice);
      expect(payment!.refunded_date).toBeTruthy();
    });

    it('splits off each partial refund, once', async () => {
      const invoice = await paidByStripe();

      await refund(3000, 'evt_r1');
      await refund(3000, 'evt_r1_again');
      expect(await rows(invoice)).toEqual(['received:70', 'refunded:30']);

      await refund(5000, 'evt_r2');
      expect(await rows(invoice)).toEqual(['received:50', 'refunded:20', 'refunded:30']);
      expect((await invoiceRow(invoice))!.status).toBe('sent');
    });

    it('does not book a refunded charge again when its payment event is replayed', async () => {
      const invoice = await paidByStripe();
      await refund(10000, 'evt_refund');

      await deliver('payment_intent.succeeded', intentObject(invoice, 'pi_1'), 'evt_replay');

      expect(await rows(invoice)).toEqual(['refunded:100']);
    });

    it('takes a disputed payment out, and puts it back if the dispute is won', async () => {
      const invoice = await paidByStripe();

      await dispute('charge.dispute.funds_withdrawn', 'evt_d1');
      expect(await rows(invoice)).toEqual(['refunded:100']);
      expect((await invoiceRow(invoice))!.status).toBe('sent');

      await dispute('charge.dispute.funds_reinstated', 'evt_d2');
      expect(await rows(invoice)).toEqual(['received:100', 'refunded:100']);
      expect((await invoiceRow(invoice))!.status).toBe('paid');
    });

    it('asks Stripe to send a refund again when its payment has not been booked yet', async () => {
      const invoice = await anInvoice(await aClient());
      const early = () => deliver('charge.refunded', {
        id: 'ch_9', payment_intent: 'pi_9', amount_refunded: 10000, currency: 'usd',
        metadata: { invoice_id: String(invoice) }
      }, 'evt_early');

      await expect(early()).rejects.toThrow(/not been booked/i);
      await deliver('payment_intent.succeeded', intentObject(invoice, 'pi_9'), 'evt_paid_late');
      await early();

      expect(await rows(invoice)).toEqual(['refunded:100']);
    });

    it('does not ask again once the person has removed the payment', async () => {
      const invoice = await paidByStripe();
      const [payment] = await paymentService.getPaymentsByInvoiceId(invoice);
      await paymentService.deletePayment(payment!.id);

      await expect(deliver('charge.refunded', {
        id: 'ch_1', payment_intent: 'pi_1', amount_refunded: 10000, currency: 'usd',
        metadata: { invoice_id: String(invoice) }
      }, 'evt_after_delete')).resolves.toMatchObject({ handled: false });
    });

    it('ignores a refund for a charge it never booked', async () => {
      await expect(refund(10000, 'evt_unknown')).resolves.toMatchObject({ handled: false });
      expect(await count('payments')).toBe(0);
    });
  });

  describe('what may not be collected or recorded', () => {
    it('makes no payment link for a cancelled invoice', async () => {
      const invoice = await anInvoice(await aClient());
      await invoiceService.updateInvoiceStatus(invoice, 'cancelled');

      await expect(stripeService.createPaymentLinkForInvoice(invoice)).rejects.toThrow(/cancelled/i);
      expect(stripeApi.paymentLinks.create).not.toHaveBeenCalled();
    });

    it('refuses a payment with a status or method that does not exist', async () => {
      const invoice = await anInvoice(await aClient());

      await expect(money(invoice, 10, { status: 'unpaid' })).rejects.toThrow(/status/i);
      await expect(money(invoice, 10, { method: 'bitcoin' })).rejects.toThrow(/method/i);
    });
  });

  describe('payments', () => {
    it('clears a reference, description and linked invoice', async () => {
      const invoice = await anInvoice(await aClient());
      const id = await paymentService.createPayment({
        date: '2026-01-01', client_name: 'A', amount: 1, method: 'cash',
        invoice_id: invoice, reference: 'r', description: 'd'
      });

      const reply = await call('PUT', `/api/payments/${id}`, {
        paymentData: { reference: '', description: '', invoice_id: null }
      });

      expect(reply.status).toBe(200);
      const row = await paymentService.getPaymentById(id) as unknown as Record<string, unknown>;
      expect([row.reference, row.description, row.invoice_id]).toEqual(['', '', null]);
    });

    it('reports how many payments a bulk delete removed', async () => {
      const id = await paymentService.createPayment({ date: '2026-01-01', client_name: 'A', amount: 1, method: 'cash' });

      const reply = await call('POST', '/api/payments/bulk-delete', { payment_ids: [id] });

      expect(reply.body.data).toEqual({ deleted_count: 1 });
    });
  });
});
