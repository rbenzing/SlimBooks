// Migration 025: revocable public invoice links
//
// A link carries the version it was issued under. Raising the invoice's version
// ends every link already sent.

import type { IDatabase } from '../../types/database.types.js';

export const up = async (db: IDatabase): Promise<void> => {
  console.log('Running migration 025: Add invoices.public_link_version');

  if (!(await db.tableExists('invoices'))) return;
  if ((await db.dialect.columnsOf(db, 'invoices')).includes('public_link_version')) return;

  const type = db.dialect.name === 'mysql' ? 'BIGINT' : 'INTEGER';
  await db.executeQuery(`ALTER TABLE invoices ADD COLUMN public_link_version ${type} NOT NULL DEFAULT 0`);
};
