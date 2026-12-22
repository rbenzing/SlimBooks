// Migration 021: the client details an issued invoice was billed to
//
// Filled when the client is next edited, so existing invoices need no backfill.

import type { IDatabase } from '../../types/database.types.js';

export const up = async (db: IDatabase): Promise<void> => {
  console.log('Running migration 021: Add invoices.billed_to');

  if (!(await db.tableExists('invoices'))) return;
  if ((await db.dialect.columnsOf(db, 'invoices')).includes('billed_to')) return;

  await db.executeQuery('ALTER TABLE invoices ADD COLUMN billed_to TEXT');
};
