/**
 * Uploading a database replaces the books, so a file that is not a SlimBooks
 * database must be refused before the live one is touched, and a file that
 * fails to open must leave the old books in place.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, copyFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import type { Request, Response } from 'express';
import { initializeDatabase, closeDatabase, activeDatabase } from '../database/index.js';
import multer from 'multer';
import { importDatabase, uploadRefusal } from './databaseController.js';

let dir: string;
let dbFile: string;
let runtime: { paths: { dataDir: string; dbFile: string }; database: { driver: 'sqlite'; file: string; timeoutMs: number } };

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  dir = mkdtempSync(join(tmpdir(), 'slimbooks-import-'));
  dbFile = join(dir, 'live.db');
  runtime = { paths: { dataDir: dir, dbFile }, database: { driver: 'sqlite', file: dbFile, timeoutMs: 5000 } };
  await initializeDatabase(runtime, { seed: false });
  await activeDatabase().executeQuery(
    "INSERT INTO users (id, name, email, username, password_hash, role, email_verified) VALUES (1, 'A', 'a@b.co', 'a', 'x', 'admin', 1)"
  );
  await activeDatabase().executeQuery("INSERT INTO clients (name, email) VALUES ('Keep me', 'k@b.co')");
});

afterEach(async () => {
  await closeDatabase();
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

const upload = async (path: string): Promise<{ status: number; error?: string }> => {
  const result: { status: number; error?: string } = { status: 200 };
  const res = {
    status(code: number) { result.status = code; return this; },
    json(body: { error?: string }) { result.error = body.error; return this; }
  } as unknown as Response;
  const req = {
    app: { locals: { runtime } },
    file: { path, originalname: 'upload.db' },
    headers: {},
    socket: {}
  } as unknown as Request;

  await (importDatabase[1] as (req: Request, res: Response) => Promise<void>)(req, res);
  return result;
};

const clientNames = async (): Promise<string[]> =>
  (await activeDatabase().getMany<{ name: string }>('SELECT name FROM clients')).map(row => row.name);

const sqliteFile = (name: string, sql: string): string => {
  const path = join(dir, name);
  const db = new Database(path);
  db.exec(sql);
  db.close();
  return path;
};

describe('database import', () => {
  it('refuses a SQLite file that is not a SlimBooks database', async () => {
    const result = await upload(sqliteFile('other.db', 'CREATE TABLE other (id INTEGER)'));

    expect(result.status).toBe(400);
    expect(result.error).toMatch(/not a SlimBooks database/i);
    expect(await clientNames()).toEqual(['Keep me']);
  });

  it('refuses a database with no administrator, which would reopen setup to anyone', async () => {
    const path = join(dir, 'noadmin.db');
    await activeDatabase().executeQuery('PRAGMA wal_checkpoint(FULL)');
    copyFileSync(dbFile, path);
    const db = new Database(path);
    db.exec('DELETE FROM users');
    db.close();

    const result = await upload(path);

    expect(result.status).toBe(400);
    expect(result.error).toMatch(/administrator/i);
    expect(await clientNames()).toEqual(['Keep me']);
  });

  it('keeps the old books when the uploaded database cannot be opened by this build', async () => {
    // The right table names with the wrong shape: passes inspection, then fails
    // during schema setup.
    const result = await upload(sqliteFile('broken.db', `
      CREATE TABLE users (role TEXT); INSERT INTO users VALUES ('admin');
      CREATE TABLE settings (nope TEXT); CREATE TABLE clients (nope TEXT); CREATE TABLE invoices (nope TEXT);
    `));

    expect(result.status).toBeGreaterThanOrEqual(400);
    expect(await clientNames()).toEqual(['Keep me']);
    // The copy is the same as the books again, and would push out an older one.
    expect(readdirSync(dir).filter(name => name.includes('.backup-'))).toEqual([]);
  });

  it('refuses a database that opens but lacks a column, and keeps the old books', async () => {
    const path = join(dir, 'short.db');
    await activeDatabase().executeQuery('PRAGMA wal_checkpoint(FULL)');
    copyFileSync(dbFile, path);
    const short = new Database(path);
    short.exec('ALTER TABLE invoices DROP COLUMN payment_terms');
    short.close();

    const result = await upload(path);

    expect(result.status).toBeGreaterThanOrEqual(400);
    expect(result.error).toContain('invoices.payment_terms');
    expect(await clientNames()).toEqual(['Keep me']);
    expect((await activeDatabase().dialect.columnsOf(activeDatabase(), 'invoices'))).toContain('payment_terms');
  });

  it('imports a SlimBooks backup', async () => {
    const path = join(dir, 'good.db');
    await activeDatabase().executeQuery('PRAGMA wal_checkpoint(FULL)');
    copyFileSync(dbFile, path);
    await activeDatabase().executeQuery('DELETE FROM clients');

    const result = await upload(path);

    expect(result.status).toBe(200);
    expect(await clientNames()).toEqual(['Keep me']);
  });
});

describe('copies kept from earlier imports', () => {
  it('keeps the three newest and removes the rest', async () => {
    for (const stamp of [1000, 2000, 3000, 4000]) writeFileSync(`${dbFile}.backup-${stamp}`, 'old');
    writeFileSync(join(dir, 'other.db.backup-1'), 'not ours');
    const path = join(dir, 'upload.db');
    await activeDatabase().executeQuery('PRAGMA wal_checkpoint(FULL)');
    copyFileSync(dbFile, path);

    expect((await upload(path)).status).toBe(200);

    // The copy this import made, and the two newest of the old ones.
    const kept = readdirSync(dir).filter(name => name.startsWith('live.db.backup-'));
    expect(kept).toHaveLength(3);
    expect(kept).toEqual(expect.arrayContaining(['live.db.backup-3000', 'live.db.backup-4000']));
    expect(readdirSync(dir)).toContain('other.db.backup-1');
  });
});

describe('a refused upload', () => {
  it('says the file is too large and what to do instead', () => {
    const refusal = uploadRefusal(new multer.MulterError('LIMIT_FILE_SIZE'));

    expect(refusal.status).toBe(413);
    expect(refusal.error).toMatch(/1 GB/);
  });

  it('passes on why a file type was refused', () => {
    expect(uploadRefusal(new Error('Only database files are allowed')))
      .toEqual({ status: 400, error: 'Only database files are allowed' });
  });
});
