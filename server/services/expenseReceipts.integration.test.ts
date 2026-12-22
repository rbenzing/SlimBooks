/**
 * Expense receipts against a real engine: the files are the evidence behind a
 * deduction, so these check what is stored, served, refused and restored.
 * SQLite always runs; MySQL runs too when TEST_MYSQL_URL is set.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';

vi.mock('../middleware/auth.js', () => {
  const pass = (_req: unknown, _res: unknown, next: () => void) => next();
  return { requireAuth: pass, requireAdmin: pass, optionalAuth: pass, requireOwnershipOrAdmin: () => pass };
});

const { initializeDatabase, closeDatabase, activeDatabase } = await import('../database/index.js');
const { scratchSettingsFrom, ensureScratchDatabase } = await import('../database/mysqlScratch.test-helper.js');
const { databaseService } = await import('../core/DatabaseService.js');
const { expenseService } = await import('./ExpenseService.js');
const { backupService } = await import('./BackupService.js');
const { exportDatabase, importDatabase } = await import('../database/transfer.util.js');
const { default: expenseRoutes } = await import('../routes/expenseRoutes.js');
const { errorHandler } = await import('../middleware/index.js');

const mysqlUrl = process.env.TEST_MYSQL_URL;
const backends = mysqlUrl ? ['sqlite', 'mysql'] : ['sqlite'];

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('pixels')]);
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from('photo')]);
const PDF = Buffer.from('%PDF-1.7\nan invoice');

interface Receipt { id: number; expense_id: number; filename: string; content_type: string; size: number }

let server: Server;
let origin: string;

const anExpense = (status: 'pending' | 'approved' | 'reimbursed' = 'pending') =>
  expenseService.createExpense({
    amount: 25, date: '2026-03-01', vendor: 'Cafe', category: 'Travel', status,
    is_billable: false, client_id: undefined
  });

const upload = async (expenseId: number, data: Buffer, filename = 'receipt.png', type = 'image/png') => {
  const form = new FormData();
  form.append('receipt', new Blob([new Uint8Array(data)], { type }), filename);
  const response = await fetch(`${origin}/api/expenses/${expenseId}/receipts`, { method: 'POST', body: form });
  const body = await response.json() as { success: boolean; data?: Receipt; error?: string };
  return { status: response.status, ...body };
};

const listed = async (expenseId: number): Promise<Receipt[]> =>
  ((await (await fetch(`${origin}/api/expenses/${expenseId}/receipts`)).json()) as { data: Receipt[] }).data;

const download = (expenseId: number, receiptId: number) =>
  fetch(`${origin}/api/expenses/${expenseId}/receipts/${receiptId}`);

const remove = (expenseId: number, receiptId: number) =>
  fetch(`${origin}/api/expenses/${expenseId}/receipts/${receiptId}`, { method: 'DELETE' });

const bytes = async (response: Response) => Buffer.from(await response.arrayBuffer());

describe.each(backends)('expense receipts on %s', backend => {
  let dir: string;

  beforeAll(async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    dir = mkdtempSync(join(tmpdir(), 'slimbooks-receipts-'));
    const paths = { dataDir: dir, dbFile: join(dir, 'books.db') };

    if (backend === 'mysql') {
      const settings = scratchSettingsFrom(mysqlUrl!, 'receipts');
      await ensureScratchDatabase(settings);
      await initializeDatabase({ paths, database: settings }, { seed: false });
    } else {
      await initializeDatabase({ paths, database: { driver: 'sqlite' } as never }, { seed: false });
    }

    const app = express();
    app.use(express.json());
    app.use('/api/expenses', expenseRoutes);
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
    for (const table of ['expense_receipts', 'expenses', 'counters', 'audit_log']) {
      await databaseService.executeQuery(`DELETE FROM ${table}`);
    }
    vi.spyOn(console, 'error').mockImplementation(() => {});
  }, 60_000);

  it('gives back exactly the file that was attached, as a download', async () => {
    const expense = await anExpense();

    const saved = await upload(expense, PDF, 'March invoice.pdf', 'application/pdf');

    expect(saved.status).toBe(201);
    expect(saved.data).toMatchObject({ filename: 'March invoice.pdf', content_type: 'application/pdf', size: PDF.length });
    const response = await download(expense, saved.data!.id);
    expect(await bytes(response)).toEqual(PDF);
    expect(response.headers.get('content-type')).toBe('application/pdf');
    expect(response.headers.get('content-disposition')).toContain('attachment');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('holds several receipts per expense and counts them on the expense', async () => {
    const expense = await anExpense();
    const bare = await anExpense();

    await upload(expense, PNG);
    await upload(expense, JPEG, 'slip.jpg', 'image/jpeg');

    expect((await listed(expense)).map(receipt => receipt.content_type)).toEqual(['image/png', 'image/jpeg']);
    const counts = new Map((await expenseService.getAllExpenses()).data.map(row => [row.id, Number(row.receipt_count)]));
    expect([counts.get(expense), counts.get(bare)]).toEqual([2, 0]);
    expect(Number((await expenseService.getExpenseById(expense))!.receipt_count)).toBe(2);
  });

  it('judges a file by its contents, not by what the browser calls it', async () => {
    const expense = await anExpense();

    const disguised = await upload(expense, Buffer.from('<svg onload="x()"/>'), 'r.png', 'image/png');
    const honest = await upload(expense, JPEG, 'scan', 'application/octet-stream');

    expect(disguised.status).toBe(400);
    expect(honest.data!.content_type).toBe('image/jpeg');
    expect(await listed(expense)).toHaveLength(1);
  });

  it('refuses a file over 10 MB', async () => {
    const expense = await anExpense();

    const reply = await upload(expense, Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024)]));

    expect(reply.status).toBe(400);
    expect(await listed(expense)).toEqual([]);
  });

  it('takes a file of just under 10 MB whole', async () => {
    const expense = await anExpense();
    const large = Buffer.concat([PNG, Buffer.alloc(10 * 1024 * 1024 - PNG.length, 7)]);

    const saved = await upload(expense, large);

    expect((await bytes(await download(expense, saved.data!.id))).equals(large)).toBe(true);
  }, 60_000);

  it('answers not found for a missing expense or another expense\'s receipt', async () => {
    const mine = await anExpense();
    const other = await anExpense();
    const saved = await upload(mine, PNG);

    expect((await upload(999999, PNG)).status).toBe(404);
    expect((await download(other, saved.data!.id)).status).toBe(404);
    expect((await remove(other, saved.data!.id)).status).toBe(404);
  });

  it('lets a receipt be removed from a pending expense', async () => {
    const expense = await anExpense();
    const saved = await upload(expense, PNG);

    expect((await remove(expense, saved.data!.id)).status).toBe(200);
    expect(await listed(expense)).toEqual([]);
  });

  it.each(['approved', 'reimbursed'] as const)('adds to but never removes from an %s expense', async status => {
    const expense = await anExpense(status);
    const saved = await upload(expense, PNG);

    expect(saved.status).toBe(201);
    expect((await remove(expense, saved.data!.id)).status).toBe(409);
    expect(await listed(expense)).toHaveLength(1);
  });

  it('will not delete an approved expense that has receipts, alone or in bulk', async () => {
    const kept = await anExpense('approved');
    await upload(kept, PNG);
    const bare = await anExpense('approved');
    const pending = await anExpense();
    await upload(pending, PNG);

    await expect(expenseService.deleteExpense(kept)).rejects.toThrow(/receipt/i);
    await expect(expenseService.bulkDeleteExpenses([bare, kept])).rejects.toThrow(/receipt/i);
    await expect(expenseService.deleteExpense(bare)).resolves.toBe(1);
    await expect(expenseService.deleteExpense(pending)).resolves.toBe(1);
  });

  it('records attaching and removing in the audit trail', async () => {
    const expense = await anExpense();
    const saved = await upload(expense, PNG, 'lunch.png');
    await remove(expense, saved.data!.id);

    await vi.waitFor(async () => {
      const rows = await databaseService.getMany<{ action: string; details: string }>(
        'SELECT action, details FROM audit_log ORDER BY id'
      );
      expect(rows.map(row => row.action)).toEqual(['expense.update', 'expense.update']);
      expect(rows.every(row => row.details.includes('lunch.png'))).toBe(true);
    });
  });

  describe('backup and restore', () => {
    const wipe = async () => {
      await databaseService.executeQuery('DELETE FROM expense_receipts');
      await databaseService.executeQuery('DELETE FROM expenses');
    };

    it('writes each file beside the dump, once, and restores it', async () => {
      const expense = await anExpense();
      const saved = await upload(expense, PDF, 'a.pdf');
      await upload(await anExpense(), PDF, 'same-file-again.pdf');
      const files = mkdtempSync(join(dir, 'files-'));

      const dump = await exportDatabase(activeDatabase(), new Date().toISOString(), files);

      expect(readdirSync(files)).toHaveLength(1);
      expect(JSON.stringify(dump)).not.toContain(PDF.toString('base64'));
      await wipe();
      await importDatabase(activeDatabase(), dump, files);
      expect(await bytes(await download(expense, saved.data!.id))).toEqual(PDF);
    });

    it('refuses a restore whose receipt file is missing or altered, keeping the target empty', async () => {
      await upload(await anExpense(), PNG);
      const files = mkdtempSync(join(dir, 'files-'));
      const dump = await exportDatabase(activeDatabase(), new Date().toISOString(), files);
      await wipe();
      writeFileSync(join(files, readdirSync(files)[0]!), JPEG);

      await expect(importDatabase(activeDatabase(), dump, files)).rejects.toThrow(/receipt/i);
      await expect(importDatabase(activeDatabase(), dump, join(dir, 'nowhere'))).rejects.toThrow(/receipt/i);
      expect(await databaseService.getMany('SELECT id FROM expenses')).toEqual([]);
    });

    it('keeps receipts in the scheduled backup', async () => {
      await upload(await anExpense(), PNG);
      const directory = join(dir, `backups-${backend}`);

      await backupService.run(activeDatabase(), { directory, retentionDays: 7, hour: 2, minute: 0 });

      expect(existsSync(join(directory, 'receipts'))).toBe(true);
      expect(readdirSync(join(directory, 'receipts'))).toHaveLength(1);
    });
  });
});
