// Dialect-neutral database export and import.
//
// JSON rather than a SQL dump, because the two dialects disagree on precisely
// the syntax a dump emits — quoting, AUTOINCREMENT, expression defaults, the
// engine clause. A dump taken from one would not load into the other, which is
// the only direction anyone actually needs.
//
// The schema is NOT part of the dump. Import runs against a database whose
// tables already exist, built by createTables() or the MySQL baseline, so this
// carries rows and nothing else.

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { IDatabase, SQLParameter } from '../types/database.types.js';
import { tableSchemas } from './schemas/tables.schema.js';
import { repairImportedBooks } from './migrations/index.js';

/**
 * Format version, so a future change can refuse an incompatible file.
 *
 * Bumped to 2 for the epoch-millisecond change. Version 1 carried timestamps as
 * text (`2026-08-12T13:54:13Z`) and those columns are now integers, so loading a
 * version 1 dump would put text into an INTEGER column — which MySQL rejects
 * outright and SQLite accepts, storing it under TEXT affinity and leaving the
 * table holding two types in one column. Refusing the file is the only honest
 * outcome; re-export from the source install with this build.
 */
export const TRANSFER_VERSION = 2;

export interface TransferTable {
  name: string;
  rows: Array<Record<string, unknown>>;
}

export interface TransferDump {
  version: number;
  /**
   * When the dump was taken, ISO 8601. Envelope metadata a person reads, not a
   * stored column — the timestamps inside `tables` are epoch milliseconds.
   */
  exportedAt: string;
  driver: string;
  tables: TransferTable[];
}

/**
 * Tables carried by a transfer, in foreign-key order.
 *
 * tableSchemas is already ordered by its dependency graph, and the token tables
 * follow because both reference users.
 *
 * Deliberately absent:
 *   migrations      the target records its own history when its schema is built
 *   boot_locks      an expiring advisory row; carrying one would block a boot
 *   scheduler_leases likewise, and a stale lease would stall the scheduler
 *                   until it expired
 *
 *   login_attempts  minutes-old failed sign-ins, meaningless on another host
 *
 * stripe_events IS carried. It is the webhook idempotency ledger, and losing it
 * means a delivery Stripe retries after the move gets processed a second time —
 * on a payment event, that records the payment twice.
 */
export const transferTables = (): string[] => [
  ...tableSchemas.map(schema => schema.name),
  'password_reset_tokens',
  'email_verification_tokens'
];

const EXCLUDED = new Set(['migrations', 'boot_locks', 'scheduler_leases', 'login_attempts']);

/** Marker for a value that was binary, so import can restore it as a Buffer. */
interface BinaryValue {
  $binary: string;
}

const isBinary = (value: unknown): value is Buffer | Uint8Array =>
  Buffer.isBuffer(value) || value instanceof Uint8Array;

const isBinaryMarker = (value: unknown): value is BinaryValue =>
  typeof value === 'object' &&
  value !== null &&
  typeof (value as BinaryValue).$binary === 'string';

/**
 * JSON.stringify turns a Buffer into {"type":"Buffer","data":[…]} — lossless
 * but roughly four bytes of JSON per byte stored, which for a 5 MB logo is
 * 20 MB of digits. Base64 is about 1.37x and reads back the same.
 */
const encodeValue = (value: unknown): unknown =>
  isBinary(value) ? { $binary: Buffer.from(value).toString('base64') } : value;

const decodeValue = (value: unknown): SQLParameter =>
  isBinaryMarker(value) ? Buffer.from(value.$binary, 'base64') : (value as SQLParameter);

/**
 * Receipts are written beside the dump, not into it: a dump is one JSON string,
 * and a few hundred photographs would pass the longest string Node can build.
 * A file is named by the hash of its contents, so it is written once however
 * many backups refer to it, and can be checked on the way back.
 */
const RECEIPTS = 'expense_receipts';

interface FileValue {
  $file: string;
}

const isFileMarker = (value: unknown): value is FileValue =>
  typeof value === 'object' && value !== null && typeof (value as FileValue).$file === 'string';

/** Everything about each receipt but the file, which is written after the snapshot. */
const receiptRows = (db: IDatabase) => db.getMany<{ id: number; sha256: string }>(
  `SELECT id, expense_id, filename, content_type, size, sha256, created_at FROM ${RECEIPTS}`
);

const exportReceipts = async (
  db: IDatabase,
  rows: Array<Record<string, unknown>>,
  filesDir: string | undefined
): Promise<Array<Record<string, unknown>>> => {
  if (rows.length === 0) return [];
  if (filesDir === undefined) throw new Error('A directory is needed to export receipt files');

  await mkdir(filesDir, { recursive: true });
  const written: Array<Record<string, unknown>> = [];
  for (const row of rows) {
    const { id, sha256 } = row as { id: number; sha256: string };
    const path = join(filesDir, sha256);

    if (!existsSync(path)) {
      // One at a time: together they need not fit in memory.
      const stored = await db.getOne<{ data: Buffer }>(`SELECT data FROM ${RECEIPTS} WHERE id = ?`, [id]);
      // Deleted since the snapshot was read.
      if (!stored) continue;
      await writeFile(`${path}.tmp`, Buffer.from(stored.data), { mode: 0o600 });
      await rename(`${path}.tmp`, path);
    }
    written.push({ ...row, data: { $file: sha256 } });
  }

  return written;
};

const readReceipt = async (name: string, filesDir: string | undefined): Promise<Buffer> => {
  const data = /^[0-9a-f]{64}$/.test(name) && filesDir !== undefined
    ? await readFile(join(filesDir, name)).catch(() => undefined)
    : undefined;

  if (!data || createHash('sha256').update(data).digest('hex') !== name) {
    throw new Error(`Receipt file ${name} is missing or altered in ${filesDir ?? '(no directory)'}`);
  }
  return data;
};

export const exportDatabase = async (
  db: IDatabase,
  now: string,
  filesDir?: string
): Promise<TransferDump> => {
  // Read as one snapshot. Nothing in here may wait on the disk: SQLite has one
  // connection, so a write made meanwhile would join this transaction.
  const tables = await db.transaction(async () => {
    const read: TransferTable[] = [];

    for (const name of transferTables()) {
      if (EXCLUDED.has(name)) continue;
      if (!(await db.tableExists(name))) continue;

      const rows = name === RECEIPTS
        ? await receiptRows(db)
        : await db.getMany<Record<string, unknown>>(`SELECT * FROM ${name}`);

      read.push({ name, rows });
    }

    return read;
  });

  for (const table of tables) {
    if (table.name === RECEIPTS) table.rows = await exportReceipts(db, table.rows, filesDir);
    table.rows = table.rows.map(row =>
      Object.fromEntries(Object.entries(row).map(([key, value]) => [key, encodeValue(value)]))
    );
  }

  return { version: TRANSFER_VERSION, exportedAt: now, driver: db.dialect.name, tables };
};

/**
 * Tables that only ever hold data a person entered.
 *
 * "Refuse a non-empty target" cannot mean "refuse any row": building a schema
 * populates several tables on its own — seeds create the administrator account
 * and the default settings, and migration 003 inserts a default design
 * template. Since the documented flow is to start once against the new database
 * and then import, a blanket rule would refuse every legitimate transfer.
 *
 * These are the tables a freshly-built database has none of, so rows here mean
 * the target already holds someone's books.
 */
const BUSINESS_TABLES: readonly string[] = [
  'clients',
  'invoices',
  'invoice_items',
  'payments',
  'expenses',
  'expense_receipts',
  'reports',
  'recurring_invoice_templates'
];

/**
 * Whether 3.x wrote this dump. Its users have no column that 4.0 added, and
 * books in use always have a user.
 */
const isBefore4 = (dump: TransferDump): boolean => {
  const user = dump.tables.find(table => table.name === 'users')?.rows[0];
  return !!user && !('sessions_revoked_at' in user);
};

/**
 * Load a dump into a database whose schema exists and which holds no books.
 *
 * The carried tables are cleared first, so the result is exactly the dump
 * rather than a merge. Merging is not defined: ids would collide and foreign
 * keys would silently attach to the wrong parents, which nobody would notice
 * until an invoice showed the wrong customer.
 */
export const importDatabase = async (
  db: IDatabase,
  dump: TransferDump,
  filesDir?: string
): Promise<number> => {
  if (dump.version !== TRANSFER_VERSION) {
    throw new Error(
      `Dump is format version ${dump.version}; this build reads version ${TRANSFER_VERSION}.`
    );
  }

  for (const table of dump.tables) {
    if (!(await db.tableExists(table.name))) {
      throw new Error(
        `Target has no table "${table.name}". Build the schema first by starting the ` +
          'application once against the new database, then import.'
      );
    }
  }

  for (const name of BUSINESS_TABLES) {
    if (!(await db.tableExists(name))) continue;

    const existing = await db.getOne<{ count: number }>(`SELECT COUNT(*) as count FROM ${name}`);

    if ((existing?.count ?? 0) > 0) {
      throw new Error(
        `Target already holds data: "${name}" has ${existing?.count} row(s). Import replaces ` +
          'rather than merges, so it refuses to run against a database that is already in use. ' +
          'Point it at an empty one.'
      );
    }
  }

  // One transaction: a dump that fails partway leaves the target empty, so the
  // corrected one can be loaded into it.
  return db.transaction(async () => {
    let written = 0;

    await db.executeQuery(db.dialect.deferForeignKeys);

    try {
      // Clear in reverse dependency order, so a child is gone before its parent
      // even with enforcement deferred — which matters if a future backend
      // ignores the defer.
      for (const table of [...dump.tables].reverse()) {
        await db.executeQuery(`DELETE FROM ${table.name}`);
      }

      for (const table of dump.tables) {
        for (const row of table.rows) {
          const columns = Object.keys(row);
          if (columns.length === 0) continue;

          const placeholders = columns.map(() => '?').join(', ');
          const columnList = columns.map(column => `\`${column}\``).join(', ');

          await db.executeQuery(
            `INSERT INTO ${table.name} (${columnList}) VALUES (${placeholders})`,
            await Promise.all(columns.map(async column => {
              const value = row[column];
              return isFileMarker(value)
                ? await readReceipt(value.$file, filesDir) as unknown as SQLParameter
                : decodeValue(value);
            }))
          );

          written++;
        }
      }

      if (isBefore4(dump)) await repairImportedBooks(db);
    } finally {
      await db.executeQuery(db.dialect.restoreForeignKeys);
    }

    return written;
  });
};
