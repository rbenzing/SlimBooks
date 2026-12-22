/**
 * Migration 018 against the real schema on real engines.
 *
 * SQLite always runs. MySQL runs when TEST_MYSQL_URL is set.
 */

import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { up } from './018_repair_escaped_text.js';
import { initializeDatabase, db as sqlite } from '../index.js';
import { buildMysqlBaseline } from '../baseline.js';
import { MySQLDatabase } from '../MySQLDatabase.js';
import { ensureScratchDatabase, scratchSettingsFrom } from '../mysqlScratch.test-helper.js';
import type { IDatabase } from '../../types/database.types.js';

const url = process.env.TEST_MYSQL_URL;
const HOOK_TIMEOUT_MS = 120_000;

interface Backend {
  name: string;
  open: () => Promise<IDatabase>;
  close: () => Promise<void>;
}

let dataDir = '';
const mysql = new MySQLDatabase();

const backends: Backend[] = [{
  name: 'sqlite',
  open: async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'slimbooks-mig018-'));
    const dbFile = join(dataDir, 'test.db');
    await initializeDatabase(
      { paths: { dataDir, dbFile }, database: { driver: 'sqlite', file: dbFile, timeoutMs: 5000 } },
      { seed: false }
    );
    return sqlite;
  },
  close: async () => {
    await sqlite.disconnect();
    rmSync(dataDir, { recursive: true, force: true });
  }
}];

if (url) {
  backends.push({
    name: 'mysql',
    open: async () => {
      const settings = scratchSettingsFrom(url, 'mig018');
      await ensureScratchDatabase(settings);
      await mysql.connect({ driver: 'mysql', settings });
      await buildMysqlBaseline(mysql);
      for (const table of ['invoices', 'clients', 'users', 'counters']) {
        await mysql.executeQuery(`DELETE FROM ${table}`);
      }
      return mysql;
    },
    close: () => mysql.disconnect()
  });
}

describe.each(backends)('migration 018 on $name', backend => {
  let db: IDatabase;

  beforeEach(async () => { db = await backend.open(); }, HOOK_TIMEOUT_MS);
  afterEach(() => backend.close(), HOOK_TIMEOUT_MS);

  const addUser = (id: number, email: string, name = 'n') =>
    db.executeQuery('INSERT INTO users (id, name, email, username) VALUES (?, ?, ?, ?)', [id, name, email, `u${id}`]);

  const column = async (table: string, name: string, id: number): Promise<unknown> =>
    (await db.getMany<Record<string, unknown>>(`SELECT ${name} AS v FROM ${table} WHERE id = ?`, [id]))[0]?.v;

  it('decodes the entities the validator produced, including ones escaped twice', async () => {
    await db.executeQuery('INSERT INTO clients (id, name, company, notes) VALUES (?, ?, ?, ?)', [
      1,
      'O&#x27;Brien &amp; Sons',
      '&lt;A&#x2F;B&#x5C;&#96;&quot;&gt;',
      'O&amp;#x27;Brien'
    ]);

    await up(db);

    expect(await column('clients', 'name', 1)).toBe("O'Brien & Sons");
    expect(await column('clients', 'company', 1)).toBe('<A/B\\`">');
    expect(await column('clients', 'notes', 1)).toBe("O'Brien");
  });

  it('leaves an invoice number escaped rather than colliding with an existing one', async () => {
    await db.executeQuery('INSERT INTO clients (id, name) VALUES (?, ?)', [1, 'c']);
    const add = (id: number, number: string) =>
      db.executeQuery('INSERT INTO invoices (id, invoice_number, client_id) VALUES (?, ?, ?)', [id, number, 1]);
    await add(1, 'A/1');
    await add(2, 'A&#x2F;1');
    await add(3, 'B&#x2F;1');

    await up(db);

    expect(await column('invoices', 'invoice_number', 2)).toBe('A&#x2F;1');
    expect(await column('invoices', 'invoice_number', 3)).toBe('B/1');
  });

  it('lowercases user emails and catches the users counter up', async () => {
    await addUser(7, ' Ada@Example.com');

    await up(db);
    await up(db);

    expect(await column('users', 'email', 7)).toBe('ada@example.com');
    const counter = await db.getMany<{ value: number }>('SELECT value FROM counters WHERE name = ?', ['users']);
    expect(Number(counter[0]?.value)).toBe(7);
  });

  // MySQL's unique index is case-insensitive, so the pair cannot exist there.
  it.skipIf(backend.name === 'mysql')('does not merge two accounts differing only in case', async () => {
    await addUser(1, 'ada@example.com');
    await addUser(2, 'ADA@example.com');

    await up(db);

    expect(await column('users', 'email', 2)).toBe('ADA@example.com');
  });
});
