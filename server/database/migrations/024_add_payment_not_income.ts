// Migration 024: money received that is not a sale
//
// An owner's own money, a loan or a transfer between accounts is recorded but
// never counted as income.

import type { IDatabase } from '../../types/database.types.js';

export const up = async (db: IDatabase): Promise<void> => {
  console.log('Running migration 024: Add payments.not_income');

  if (!(await db.tableExists('payments'))) return;
  if ((await db.dialect.columnsOf(db, 'payments')).includes('not_income')) return;

  const type = db.dialect.name === 'mysql' ? 'BIGINT' : 'INTEGER';
  await db.executeQuery(`ALTER TABLE payments ADD COLUMN not_income ${type} NOT NULL DEFAULT 0`);
};
