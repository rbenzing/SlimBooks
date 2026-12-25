/**
 * `POST /api/email/send` writes the message itself. The caller names an invoice;
 * who it goes to and what it says come from the books, so the company's mail
 * account cannot be used to send anything else.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request, Response } from 'express';
import { initializeDatabase, closeDatabase, activeDatabase } from '../database/index.js';
import { emailService } from '../services/EmailService.js';
import { settingsService } from '../services/SettingsService.js';
import { auditService } from '../services/AuditService.js';
import { sendEmail } from './emailController.js';

interface Sent { to: string; subject: string; html: string; text: string }

let dir: string;
let sent: Sent[];
let configured: boolean;

const evil = '<img src=x onerror="a()">&';

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  dir = mkdtempSync(join(tmpdir(), 'slimbooks-mail-'));
  const file = join(dir, 'books.db');
  await initializeDatabase(
    { paths: { dataDir: dir, dbFile: file }, database: { driver: 'sqlite', file, timeoutMs: 5000 } },
    { seed: false }
  );
  sent = [];
  configured = true;
  vi.spyOn(emailService, 'getStatus').mockImplementation(async () => ({
    canSendEmails: configured, missingFields: configured ? [] : ['smtp_host']
  }) as Awaited<ReturnType<typeof emailService.getStatus>>);
  vi.spyOn(emailService, 'sendEmail').mockImplementation(async message => {
    sent.push(message as Sent);
    return { success: true, message: 'Email sent' };
  });
  vi.spyOn(auditService, 'record');

  await activeDatabase().executeQuery("INSERT INTO clients (id, name, email) VALUES (1, 'Ada', 'ada@example.com')");
  await activeDatabase().executeQuery(
    `INSERT INTO invoices (id, invoice_number, client_id, client_name, client_email, amount, total_amount,
                           status, issue_date, due_date, notes)
     VALUES (1, 'INV-1', 1, 'Ada', 'old@example.com', 1000, 1234.5, 'sent', '2026-01-01', '2026-03-05', ?)`,
    [evil]
  );
  await settingsService.saveMultipleSettings({
    company_settings: { value: { companyName: 'Acme', email: 'books@acme.test' }, category: 'company' },
    currency_format_settings: {
      value: { currency: 'EUR', symbolPosition: 'after', decimalPlaces: 2, thousandsSeparator: '.', decimalSeparator: ',' },
      category: 'general'
    },
    date_time_settings: { value: { dateFormat: 'DD/MM/YYYY', timeFormat: '24-hour' }, category: 'general' }
  });
});

afterEach(async () => {
  vi.useRealTimers();
  await closeDatabase();
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const post = async (body: unknown): Promise<{ status: number; error?: string; success?: boolean }> => {
  const result: { status: number; error?: string; success?: boolean } = { status: 200 };
  const req = {
    body,
    user: { id: 7, email: 'staff@acme.test' },
    app: { locals: { runtime: { urls: { publicUrl: 'https://books.acme.test' } } } },
    headers: {},
    socket: {}
  } as unknown as Request;
  const res = {
    status(code: number) { result.status = code; return this; },
    json(reply: { success?: boolean }) { result.success = reply.success; return this; }
  } as unknown as Response;

  await new Promise<void>(resolve => {
    void (sendEmail as unknown as (req: Request, res: Response, next: (error?: Error & { statusCode?: number }) => void) => Promise<void>)(
      req, res, error => {
        if (error) Object.assign(result, { status: error.statusCode, error: error.message });
        resolve();
      }
    )?.then(resolve);
  });
  return result;
};

describe('sending an invoice', () => {
  it("goes to the client's current address with a link and the figures as Settings formats them", async () => {
    expect((await post({ invoiceId: 1, kind: 'invoice' })).success).toBe(true);

    const [message] = sent;
    expect(message!.to).toBe('ada@example.com');
    expect(message!.subject).toBe('Invoice INV-1 from Acme');
    for (const body of [message!.html, message!.text]) {
      expect(body).toContain('1.234,50€');
      expect(body).toContain('05/03/2026');
      expect(body).toMatch(/https:\/\/books\.acme\.test\/invoice\/1\?token=\S+/);
    }
  });

  it('takes nothing about the message from the caller', async () => {
    await post({
      invoiceId: 1, kind: 'invoice',
      to: 'victim@elsewhere.test', subject: 'Urgent', html: '<p>pay me</p>', text: 'pay me'
    });

    expect(sent[0]!.to).toBe('ada@example.com');
    expect(JSON.stringify(sent[0])).not.toMatch(/pay me|Urgent|victim/);
  });

  it('escapes what people typed in the HTML and leaves the plain text alone', async () => {
    await activeDatabase().executeQuery('UPDATE clients SET name = ? WHERE id = 1', [evil]);
    await activeDatabase().executeQuery('UPDATE invoices SET client_name = ? WHERE id = 1', [evil]);

    await post({ invoiceId: 1, kind: 'invoice' });

    expect(sent[0]!.html).not.toContain('<img');
    expect(sent[0]!.html).toContain('&#60;img');
    expect(sent[0]!.text).toContain(evil);
  });

  it('leaves the notes to the linked page, so free text is not mailed out', async () => {
    await post({ invoiceId: 1, kind: 'invoice' });

    expect(sent[0]!.html).not.toContain('onerror');
    expect(sent[0]!.text).not.toContain('onerror');
  });

  it('cuts a client name or invoice number that got in over length', async () => {
    const name = 'n'.repeat(5000);
    const number = 'INV-' + '9'.repeat(5000);
    await activeDatabase().executeQuery('UPDATE clients SET name = ? WHERE id = 1', [name]);
    await activeDatabase().executeQuery('UPDATE invoices SET client_name = ?, invoice_number = ? WHERE id = 1', [name, number]);

    await post({ invoiceId: 1, kind: 'invoice' });

    for (const part of [sent[0]!.subject, sent[0]!.html, sent[0]!.text]) {
      expect(part).not.toContain('n'.repeat(101));
      expect(part).not.toContain('9'.repeat(51));
    }
  });

  it('records who sent which invoice to whom', async () => {
    await post({ invoiceId: 1, kind: 'invoice' });

    expect(auditService.record).toHaveBeenCalledWith(expect.objectContaining({
      action: 'email.send', actorUserId: 7, targetType: 'invoice', targetId: 1,
      details: { kind: 'invoice', to: 'ada@example.com', subject: 'Invoice INV-1 from Acme' }
    }));
  });

  it.each([
    ['2026-03-05T17:00:00Z', 'Due Soon'],
    ['2026-03-06T17:00:00Z', 'Overdue']
  ])('words a reminder sent at %s as %s', async (now, wording) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(now));

    await post({ invoiceId: 1, kind: 'reminder' });

    expect(sent[0]!.subject).toBe('Payment Reminder: Invoice INV-1 - Acme');
    expect(sent[0]!.text).toContain(`Status: ${wording}`);
  });

  it.each([
    [{ invoiceId: 99, kind: 'invoice' }, 404],
    [{ invoiceId: 'one', kind: 'invoice' }, 400],
    [{ invoiceId: 1, kind: 'newsletter' }, 400],
    [{ to: 'ada@example.com', subject: 'Hi', html: '<p>Hi</p>' }, 400]
  ])('refuses %j', async (body, status) => {
    expect((await post(body)).status).toBe(status);
    expect(sent).toEqual([]);
  });

  it('refuses when the client has been deleted', async () => {
    await activeDatabase().executeQuery('UPDATE clients SET deleted_at = 1 WHERE id = 1');

    expect((await post({ invoiceId: 1, kind: 'invoice' })).error).toMatch(/client/i);
    expect(sent).toEqual([]);
  });

  it('says what is missing when email is not set up', async () => {
    configured = false;

    expect((await post({ invoiceId: 1, kind: 'invoice' })).error).toContain('smtp_host');
    expect(sent).toEqual([]);
  });
});
