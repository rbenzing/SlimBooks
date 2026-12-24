// What a CSV import leaves out has to be said, by the line the person can find.

import type { ImportOutcome } from '@/types';

export interface ReadRows<T> {
  rows: T[];
  /** The line of the file each sent row came from; line 1 is the header. */
  lines: number[];
  skipped: string[];
}

export const readRows = <S, T>(source: S[], read: (row: S, index: number) => { row: T; errors: string[] }): ReadRows<T> => {
  const result: ReadRows<T> = { rows: [], lines: [], skipped: [] };
  source.forEach((raw, index) => {
    const { row, errors } = read(raw, index);
    if (errors.length === 0) {
      result.rows.push(row);
      result.lines.push(index + 2);
    } else {
      result.skipped.push(`Row ${index + 2}: ${errors.join(' ')}`);
    }
  });
  return result;
};

/** The server counts the rows it was sent; the person counts lines. */
export const withSkipped = (outcome: ImportOutcome, { lines, skipped }: ReadRows<unknown>): ImportOutcome => ({
  ...outcome,
  failed: outcome.failed + skipped.length,
  errors: [
    ...skipped,
    ...outcome.errors.map(error =>
      error.replace(/^(?:Client|Expense|Payment) (\d+):/, (text, sent: string) => `Row ${lines[Number(sent) - 1] ?? text}:`))
  ]
});

export const nothingSent = ({ skipped }: ReadRows<unknown>): ImportOutcome =>
  ({ imported: 0, failed: skipped.length, errors: skipped, span: null });
