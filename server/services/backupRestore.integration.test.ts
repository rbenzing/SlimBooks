/**
 * A scheduled backup restored into an empty database gives the same books back:
 * every row of every table, and every receipt byte for byte. SQLite always
 * runs; MySQL runs too when TEST_MYSQL_URL is set.
 */
import { describe, it, expect, afterAll, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const { initializeDatabase, closeDatabase, activeDatabase } = await import('../database/index.js');
const { scratchSettingsFrom, ensureScratchDatabase } = await import('../database/mysqlScratch.test-helper.js');
const { databaseService } = await import('../core/DatabaseService.js');
const { clientService } = await import('./ClientService.js');
const { invoiceService } = await import('./InvoiceService.js');
const { paymentService } = await import('./PaymentService.js');
const { expenseService } = await import('./ExpenseService.js');
const { receiptService } = await import('./ReceiptService.js');
const { backupService } = await import('./BackupService.js');
const { importDatabase, transferTables } = await import('../database/transfer.util.js');

const mysqlUrl = process.env.TEST_MYSQL_URL;
const backends = mysqlUrl ? ['sqlite', 'mysql'] : ['sqlite'];
const root = mkdtempSync(join(tmpdir(), 'slimbooks-restore-'));
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('pixels')]);

const open = async (backend: string, name: string) => {
  const paths = { dataDir: root, dbFile: join(root, `${name}.db`) };
  if (backend === 'mysql') {
    const settings = scratchSettingsFrom(mysqlUrl!, name);
    await ensureScratchDatabase(settings);
    await initializeDatabase({ paths, database: settings }, { seed: false });
    for (const table of [...transferTables()].reverse()) await databaseService.executeQuery(`DELETE FROM ${table}`);
  } else {
    await initializeDatabase({ paths, database: { driver: 'sqlite' } as never }, { seed: false });
  }
};

const books = async (): Promise<Record<string, unknown[]>> => {
  const tables: Record<string, unknown[]> = {};
  for (const table of transferTables()) {
    const rows = await databaseService.getMany<Record<string, unknown>>(`SELECT * FROM ${table}`);
    tables[table] = rows.map(row => JSON.stringify(row, Object.keys(row).sort())).sort();
  }
  return tables;
};

afterAll(async () => {
  await closeDatabase();
  rmSync(root, { recursive: true, force: true });
}, 120_000);

describe.each(backends)('restoring a scheduled backup on %s', backend => {
  it('gives back every row and receipt', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {});
    await open(backend, `source_${backend}`);
    const client = await clientService.createClient({ name: 'Acme Ltd' });
    const invoice = await invoiceService.createInvoice({ client_id: client, amount: 100, status: 'sent' });
    await paymentService.createPayment({ date: '2026-03-10', client_name: 'Acme Ltd', invoice_id: invoice, amount: 40, method: 'check' });
    const expense = await expenseService.createExpense({ amount: 25, date: '2026-03-01', category: 'Meals', is_billable: false, client_id: undefined });
    await receiptService.add(expense, { originalname: 'lunch.png', buffer: PNG });
    const before = await books();

    const directory = join(root, `backups_${backend}`);
    const { path } = await backupService.run(activeDatabase(), { directory, retentionDays: 30, hour: 2, minute: 0 });
    await closeDatabase();

    await open(backend, `target_${backend}`);
    await importDatabase(activeDatabase(), JSON.parse(readFileSync(path, 'utf8')), join(directory, 'receipts'));

    expect(await books()).toEqual(before);
    expect(before.expense_receipts).toHaveLength(1);
    await closeDatabase();
  }, 120_000);
});
