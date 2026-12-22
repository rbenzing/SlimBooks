// Migration 019: the day a refunded payment went back
//
// Without it a refund could only be taken out of the period the money arrived
// in, which rewrites a period that may already have been filed.

import type { IDatabase } from '../../types/database.types.js';

export const up = async (db: IDatabase): Promise<void> => {
  console.log('Running migration 019: Add payments.refunded_date');

  if (!(await db.tableExists('payments'))) return;
  if ((await db.dialect.columnsOf(db, 'payments')).includes('refunded_date')) return;

  await db.executeQuery('ALTER TABLE payments ADD COLUMN refunded_date TEXT');
};
