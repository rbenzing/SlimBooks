/**
 * The company's time zone decides which day the server writes on money.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeDatabase, closeDatabase, activeDatabase } from '../database/index.js';
import { settingsService } from '../services/SettingsService.js';
import { markOverdueInvoices } from '../services/invoiceSettlement.util.js';
import { invoiceService } from '../services/InvoiceService.js';
import { invoiceNumberService } from '../services/InvoiceNumberService.js';
import { recurringInvoiceTemplateService } from '../services/RecurringInvoiceTemplateService.js';
import { companyToday } from './companyDay.util.js';

let dir: string;

/** New Year's morning in UTC, still New Year's Eve in Honolulu. */
const NEW_YEAR_UTC = new Date('2027-01-01T05:00:00Z');

const useZone = (zone: string) => settingsService.saveSetting('default_timezone', zone, 'general');

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  dir = mkdtempSync(join(tmpdir(), 'slimbooks-day-'));
  const file = join(dir, 'books.db');
  await initializeDatabase(
    { paths: { dataDir: dir, dbFile: file }, database: { driver: 'sqlite', file, timeoutMs: 5000 } },
    { seed: false }
  );
  await activeDatabase().executeQuery("INSERT INTO clients (id, name, email) VALUES (1, 'C', 'c@b.co')");
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NEW_YEAR_UTC);
});

afterEach(async () => {
  vi.useRealTimers();
  await closeDatabase();
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const invoiceDueOn = (due: string) => activeDatabase().executeQuery(
  `INSERT INTO invoices (id, invoice_number, client_id, amount, total_amount, status, issue_date, due_date)
   VALUES (1, 'A-1', 1, 10, 10, 'sent', '2026-12-01', ?)`,
  [due]
);

const statusOfInvoice = async () =>
  (await activeDatabase().getOne<{ status: string; paid_date: string | null }>(
    'SELECT status, paid_date FROM invoices WHERE id = 1'
  ))!;

describe('companyToday', () => {
  it('gives the day in the saved time zone', async () => {
    await useZone('Pacific/Honolulu');
    expect(await companyToday()).toBe('2026-12-31');

    await useZone('Pacific/Auckland');
    expect(await companyToday()).toBe('2027-01-01');
  });

  it('gives the server day when no usable time zone is saved', async () => {
    // The suite runs in America/New_York.
    expect(await companyToday()).toBe('2027-01-01');

    vi.setSystemTime(new Date('2027-01-01T03:00:00Z'));
    expect(await companyToday()).toBe('2026-12-31');

    await useZone('Mars/Olympus');
    expect(await companyToday()).toBe('2026-12-31');
  });
});

describe('the company day on the books', () => {
  beforeEach(() => useZone('Pacific/Honolulu'));

  it('does not call an invoice overdue on the day it is due', async () => {
    await invoiceDueOn('2026-12-31');

    expect(await markOverdueInvoices()).toBe(0);
    expect(await invoiceService.getOverdueInvoices()).toEqual([]);
    expect((await statusOfInvoice()).status).toBe('sent');
  });

  it('dates a payment with no day given', async () => {
    await invoiceDueOn('2026-12-31');

    await invoiceService.updateInvoiceStatus(1, 'paid');

    expect((await statusOfInvoice()).paid_date).toBe('2026-12-31');
  });

  it('numbers an invoice in the month the company is in', async () => {
    expect(await invoiceNumberService.generateInvoiceNumber()).toContain('-202612-');
  });

  it('does not raise a recurring invoice before its day', async () => {
    await activeDatabase().executeQuery(
      `INSERT INTO recurring_invoice_templates
         (name, client_id, amount, frequency, payment_terms, next_invoice_date, is_active)
       VALUES ('Rent', 1, 10, 'monthly', 'Net 30', '2027-01-01', 1)`
    );

    expect(await recurringInvoiceTemplateService.getTemplatesDueForProcessing()).toEqual([]);
  });
});
