// Migration 023: when a user last signed out
//
// Every token issued before this instant is refused.

import type { IDatabase } from '../../types/database.types.js';

export const up = async (db: IDatabase): Promise<void> => {
  console.log('Running migration 023: Add users.sessions_revoked_at');

  if (!(await db.tableExists('users'))) return;
  if ((await db.dialect.columnsOf(db, 'users')).includes('sessions_revoked_at')) return;

  const type = db.dialect.name === 'mysql' ? 'BIGINT' : 'INTEGER';
  await db.executeQuery(`ALTER TABLE users ADD COLUMN sessions_revoked_at ${type}`);
};
