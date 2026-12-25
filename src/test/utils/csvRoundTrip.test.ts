/** What CSV export writes, the import must read back unchanged. */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { asText, exportToCSV, parseCSV } from '@/utils/data/import-export.util';
import type { CSVRecord } from '@/types';

const written = async (rows: CSVRecord[]): Promise<string> => {
  let file: Blob | undefined;
  URL.createObjectURL = vi.fn((blob: Blob) => { file = blob; return 'blob:x'; }) as never;
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
  exportToCSV(rows, 'f.csv');
  // A FileReader drops the byte-order mark, as it does for an import.
  return (await file!.text()).replace(/^\uFEFF/, '');
};

afterEach(() => vi.restoreAllMocks());

describe('a value read back from a CSV file', () => {
  it.each([
    'one line\nand another',
    'a "quoted" word, and a comma\r\nthen a line',
    'plain'
  ])('keeps %j whole', async notes => {
    const rows = parseCSV(await written([{ notes, amount: '5' }, { notes: 'next', amount: '6' }]));

    expect(rows).toEqual([{ notes, amount: '5' }, { notes: 'next', amount: '6' }]);
  });

  // A spreadsheet runs a cell starting like this unless it is marked as text.
  it.each(['=HYPERLINK("x")', '+1 555 0100', '-dash', '@handle'])('marks %j as text, and unmarks it', async value => {
    const file = await written([{ notes: asText(value) }]);

    expect(file.split('\n')[1]!.replace(/^"/, '')).toMatch(/^'/);
    expect(parseCSV(file)).toEqual([{ notes: value }]);
  });

  it('leaves an apostrophe that was typed', () => {
    expect(parseCSV("name\n'Tis the season")).toEqual([{ name: "'Tis the season" }]);
  });

  // A file from elsewhere may hold a bare quote. It must not take the other rows.
  it.each([
    ['inside a value', '12" monitor'],
    ['opening a value and never closed', '"12 monitor'],
    ['opening a value and closed mid-way', '"12" monitor']
  ])('keeps the other rows when a quote is %s', (_where, typed) => {
    expect(parseCSV(`item,amount\n${typed},100\nPaper,5\n"Ink, black",9`)).toEqual([
      { item: typed, amount: '100' },
      { item: 'Paper', amount: '5' },
      { item: 'Ink, black', amount: '9' }
    ]);
  });

  it('reads Windows line endings and skips nothing', () => {
    expect(parseCSV('a,b\r\n1,2\r\n3,4\r\n')).toEqual([{ a: '1', b: '2' }, { a: '3', b: '4' }]);
  });
});
