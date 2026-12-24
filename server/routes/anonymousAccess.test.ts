/**
 * What somebody who is not signed in can see and set off, over real HTTP
 * against a freshly built SQLite database.
 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import { request as httpRequest, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { initializeDatabase, db } from '../database/index.js';
import invoiceRoutes from './invoiceRoutes.js';
import { createPdfRoutes } from './pdfRoutes.js';
import { createHealthRoutes } from './healthRoutes.js';
import { errorHandler } from '../middleware/index.js';
import { invoiceService } from '../services/InvoiceService.js';
import { pdfService } from '../services/PdfService.js';
import { settingsService } from '../services/SettingsService.js';
import type { Runtime } from '../runtime/types.js';

const get = (path: string): Promise<{ status: number; body: { data?: Record<string, unknown> } }> =>
  new Promise((resolve, reject) => {
    const req = httpRequest(`${origin}${path}`, response => {
      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(chunk as Buffer));
      response.on('end', () => resolve({
        status: response.statusCode ?? 0,
        body: JSON.parse(Buffer.concat(chunks).toString() || '{}') as { data?: Record<string, unknown> }
      }));
    });
    req.on('error', reject);
    req.end();
  });

let server: Server;
let origin: string;
let dataDir: string;
let token: string;

beforeAll(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'slimbooks-anonymous-'));
  const dbFile = join(dataDir, 'test.db');
  await initializeDatabase({
    paths: { dataDir, dbFile },
    database: { driver: 'sqlite', file: dbFile, timeoutMs: 5000 }
  });

  await settingsService.saveSetting('company.company_settings',
    { companyName: 'Acme', address: '1 Main St', accountingMethod: 'cash', fiscalYearStartMonth: 4 }, 'company');
  await db.executeQuery("INSERT INTO clients (id, name, email) VALUES (1, 'Client', 'client@example.com')");
  for (const [id, deleted] of [[1, null], [2, Date.now()]] as const) {
    await db.executeQuery(
      `INSERT INTO invoices (id, invoice_number, client_id, amount, total_amount, status, issue_date, due_date,
                             email_error, stripe_payment_intent_id, deleted_at)
       VALUES (?, ?, 1, 10, 10, 'sent', '2026-01-01', '2026-02-01', 'smtp said no', 'pi_secret', ?)`,
      [id, `INV-${id}`, deleted]
    );
  }
  token = (await invoiceService.generatePublicInvoiceToken(1, 'http://books.test')).token;

  const runtime = { urls: { publicUrl: 'http://books.test' }, features: {}, listener: {}, pdf: {} } as unknown as Runtime;
  const app = express();
  app.locals.runtime = runtime;
  app.use('/api/invoices', invoiceRoutes);
  app.use('/api/pdf', createPdfRoutes(runtime));
  app.use('/api/health', createHealthRoutes(runtime));
  app.use(errorHandler);
  await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  await db.disconnect();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('the public invoice', () => {
  it('carries what the document shows and nothing internal', async () => {
    const { status, body } = await get(`/api/invoices/public/1?token=${token}`);

    expect(status).toBe(200);
    expect(body.data).toMatchObject({ invoice_number: 'INV-1', client_name: 'Client', total_amount: 10 });
    for (const internal of ['email_error', 'email_status', 'stripe_payment_intent_id', 'client_id']) {
      expect(body.data).not.toHaveProperty(internal);
    }
    expect(body.data?.companySettings).toEqual({ companyName: 'Acme', address: '1 Main St' });
  });

  it('is gone once the invoice is deleted', async () => {
    const deleted = (await invoiceService.generatePublicInvoiceToken(2, 'http://books.test')).token;

    expect((await get(`/api/invoices/public/2?token=${deleted}`)).status).toBe(401);
  });
});

describe('a public PDF', () => {
  it('is not rendered for a token that does not open the invoice', async () => {
    const render = vi.spyOn(pdfService, 'generateInvoicePDF').mockResolvedValue(Buffer.from('%PDF-'));

    expect((await get('/api/pdf/invoice/1?token=junk')).status).toBe(401);
    expect((await get('/api/pdf/invoice/999?token=junk')).status).toBe(401);
    expect(render).not.toHaveBeenCalled();
    render.mockRestore();
  });
});

describe('detailed health', () => {
  it('is not open to the public', async () => {
    expect((await get('/api/health/detailed')).status).toBe(401);
  });
});
