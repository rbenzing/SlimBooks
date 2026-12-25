/** The transaction CSV is opened in spreadsheets, so what a client typed must stay text. */
import { describe, it, expect, vi } from 'vitest';
import { exportToCSV, taxTransactionRows } from '@/utils/data/import-export.util';
import { type TaxTransaction } from '@/types';

const refund: TaxTransaction = {
  date: '2026-04-05', kind: 'refund', party: '=HYPERLINK("x")', category: '', line: '2', group: null,
  description: '@cmd', reference: '+1', amount: -110, counted: -100, salesTax: -10, status: '',
  expense_id: null, receipts: 0, payment_method: '', receipt_files: []
};

describe('taxTransactionRows', () => {
  it('keeps negative money as numbers and typed text from running as a formula', () => {
    expect(taxTransactionRows([refund])[0]).toMatchObject({
      Party: '\'=HYPERLINK("x")', Description: '\'@cmd', Reference: '\'+1',
      Amount: '-110.00', Counted: '-100.00', 'Sales tax': '-10.00'
    });
  });
});

describe('exportToCSV', () => {
  it('quotes a value that spans lines', async () => {
    let written: Blob | undefined;
    URL.createObjectURL = vi.fn((blob: Blob) => { written = blob; return 'blob:x'; }) as never;
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});

    exportToCSV([{ notes: 'one\ntwo' }], 'x.csv');

    expect(await written!.text()).toBe('\uFEFFnotes\n"one\ntwo"');
  });
});
