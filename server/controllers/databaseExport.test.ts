/**
 * The downloaded database must be one moment of the books, however long the
 * download takes. Streaming the live file sends whatever pages are there when
 * the stream reaches them.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, rmSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';
import Database from 'better-sqlite3';
import type { Request, Response } from 'express';
import { initializeDatabase, closeDatabase, activeDatabase } from '../database/index.js';
import { exportDatabase } from './databaseController.js';

let dir: string;
let runtime: { paths: { dataDir: string; dbFile: string }; database: { driver: 'sqlite'; file: string; timeoutMs: number } };

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  dir = mkdtempSync(join(tmpdir(), 'slimbooks-export-'));
  const dbFile = join(dir, 'live.db');
  runtime = { paths: { dataDir: dir, dbFile }, database: { driver: 'sqlite', file: dbFile, timeoutMs: 5000 } };
  await initializeDatabase(runtime, { seed: false });
  // Large enough that the file cannot all be buffered before the reader starts.
  await activeDatabase().transaction(async () => {
    for (let i = 0; i < 4000; i++) {
      await activeDatabase().executeQuery(
        'INSERT INTO clients (name, notes) VALUES (?, ?)', ['before', 'x'.repeat(2000)]
      );
    }
  });
  await activeDatabase().executeQuery('PRAGMA wal_checkpoint(FULL)');
}, 60_000);

afterEach(async () => {
  await closeDatabase();
  rmSync(dir, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('database download', () => {
  it('is one moment of the books, and leaves no copy behind', async () => {
    const body = new PassThrough({ highWaterMark: 1024 });
    const res = Object.assign(body, {
      setHeader: () => res,
      status: () => res,
      json: () => res,
      headersSent: false
    }) as unknown as Response;
    const req = { app: { locals: { runtime } }, headers: {}, socket: {} } as unknown as Request;

    await exportDatabase(req, res);
    await new Promise(resolve => setTimeout(resolve, 100));
    await activeDatabase().executeQuery("UPDATE clients SET name = 'after'");
    await activeDatabase().executeQuery('PRAGMA wal_checkpoint(FULL)');

    const chunks: Buffer[] = [];
    for await (const chunk of body) chunks.push(chunk as Buffer);
    const copy = join(dir, 'copy.db');
    writeFileSync(copy, Buffer.concat(chunks));
    const db = new Database(copy, { readonly: true });
    const names = db.prepare('SELECT DISTINCT name FROM clients').all();
    db.close();

    expect(names).toEqual([{ name: 'before' }]);
    await vi.waitFor(() =>
      expect(readdirSync(dir).filter(name => name.startsWith('export-'))).toEqual([]));
  }, 60_000);
});
