// Migration 018: undo HTML escaping in stored text, and settle user identities
//
// The request validator used to `.escape()` text before it was saved, so
// "O'Brien & Sons" is stored as "O&#x27;Brien &amp; Sons". React escapes on
// output, which made the entities visible. Two related repairs ride along: user
// emails are now stored lowercase, and first-run setup used to insert the
// administrator without advancing the `users` counter.
//
// Rows are read and rewritten in TypeScript, so there is nothing dialect
// specific here. Idempotent: decoding runs until nothing is left to decode.

import type { IDatabase } from '../../types/database.types.js';
import { normalizeEmail } from '../../utils/emailAddress.util.js';

/** The columns a request body could write through the validator, or copy from one that did. */
const TEXT_COLUMNS: Record<string, readonly string[]> = {
  users: ['name'],
  clients: ['name', 'company', 'phone', 'address', 'city', 'state', 'zipCode', 'country', 'tax_id', 'notes'],
  invoices: ['invoice_number', 'description', 'notes', 'client_name', 'client_address', 'client_phone', 'payment_terms'],
  invoice_items: ['description'],
  expenses: ['vendor', 'category', 'description'],
  payments: ['client_name', 'reference', 'description'],
  invoice_design_templates: ['name'],
  recurring_invoice_templates: ['name', 'payment_terms', 'description', 'notes']
};

/** What validator's `escape()` produces. `&amp;` last, or it would decode twice in one pass. */
const ENTITIES: ReadonlyArray<readonly [string, string]> = [
  ['&quot;', '"'], ['&#x27;', "'"], ['&lt;', '<'], ['&gt;', '>'],
  ['&#x2F;', '/'], ['&#x5C;', '\\'], ['&#96;', '`'], ['&amp;', '&']
];

// Repeats because a record saved again while showing entities was escaped again.
const decode = (value: string): string => {
  const next = ENTITIES.reduce((text, [entity, char]) => text.split(entity).join(char), value);
  return next === value ? value : decode(next);
};

const decodeColumns = async (db: IDatabase): Promise<void> => {
  for (const [table, columns] of Object.entries(TEXT_COLUMNS)) {
    if (!(await db.tableExists(table))) continue;
    const present = await db.dialect.columnsOf(db, table);

    for (const column of columns.filter(name => present.includes(name))) {
      const rows = await db.getMany<{ id: number; value: string }>(
        `SELECT id, \`${column}\` AS value FROM ${table} WHERE \`${column}\` LIKE ?`,
        ['%&%;%']
      );

      for (const row of rows) {
        const value = decode(row.value);
        if (value === row.value) continue;

        if (column === 'invoice_number') {
          const taken = await db.getMany(`SELECT id FROM ${table} WHERE invoice_number = ? AND id != ?`, [value, row.id]);
          if (taken.length > 0) {
            console.warn(`Migration 018: invoice ${row.id} keeps its number; "${value}" is already in use`);
            continue;
          }
        }

        await db.executeQuery(
          `UPDATE ${table} SET \`${column}\` = ?, updated_at = ${db.dialect.now()} WHERE id = ?`,
          [value, row.id]
        );
      }
    }
  }
};

const lowercaseEmails = async (db: IDatabase): Promise<void> => {
  const users = await db.getMany<{ id: number; email: string }>('SELECT id, email FROM users');

  for (const user of users) {
    const email = normalizeEmail(user.email);
    if (email === user.email) continue;

    if (users.some(other => other.id !== user.id && normalizeEmail(other.email) === email)) {
      console.warn(`Migration 018: user ${user.id} shares an address with another account; left unchanged`);
      continue;
    }

    await db.executeQuery(
      `UPDATE users SET email = ?, updated_at = ${db.dialect.now()} WHERE id = ?`,
      [email, user.id]
    );
  }
};

const advanceUsersCounter = async (db: IDatabase): Promise<void> => {
  const highest = Number((await db.getMany<{ id: number | null }>('SELECT MAX(id) AS id FROM users'))[0]?.id ?? 0);
  if (highest === 0) return;

  const now = db.dialect.now();
  const counter = (await db.getMany<{ value: number }>('SELECT value FROM counters WHERE name = ?', ['users']))[0];

  if (!counter) {
    await db.executeQuery(
      `INSERT INTO counters (name, value, created_at, updated_at) VALUES (?, ?, ${now}, ${now})`,
      ['users', highest]
    );
  } else if (Number(counter.value) < highest) {
    await db.executeQuery(`UPDATE counters SET value = ?, updated_at = ${now} WHERE name = ?`, [highest, 'users']);
  }
};

export const up = async (db: IDatabase): Promise<void> => {
  console.log('Running migration 018: Repair escaped text, user emails and the users counter');

  await decodeColumns(db);

  if (await db.tableExists('users')) {
    await lowercaseEmails(db);
    await advanceUsersCounter(db);
  }

  console.log('Migration 018 completed successfully');
};

export const down = async (): Promise<void> => {
  throw new Error('Migration 018 cannot be reversed: the escaped originals are not recorded');
};
