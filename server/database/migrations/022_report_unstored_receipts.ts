// Migration 022: say which receipts were never stored
//
// Earlier versions saved a made-up file name and discarded the file, so those
// expenses look as though they have evidence and have none. The table that now
// holds receipts is created from tables.schema.ts before migrations run.

import type { IDatabase } from '../../types/database.types.js';

export const up = async (db: IDatabase): Promise<void> => {
  console.log('Running migration 022: Check for receipts that were never stored');

  if (!(await db.tableExists('expenses'))) return;

  const rows = await db.getMany<{ id: number; date: string; vendor: string | null }>(
    "SELECT id, date, vendor FROM expenses WHERE receipt_url LIKE 'receipt!_%' ESCAPE '!' ORDER BY date"
  );
  if (rows.length === 0) return;

  console.warn(
    `${rows.length} expense(s) were marked as having a receipt that was never saved. ` +
      'Attach each one again: ' +
      rows.map(row => `#${row.id} (${row.date} ${row.vendor ?? ''})`.trim()).join(', ')
  );
};
