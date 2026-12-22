// Files attached to an expense: the evidence behind a deduction.
//
// The bytes live in the database, so they travel with it, and are only ever
// served to a signed-in user.

import { createHash } from 'node:crypto';
import { databaseService } from '../core/DatabaseService.js';
import { expenseService } from './ExpenseService.js';
import type { ExpenseReceipt } from '../types/index.js';
import { AppError, NotFoundError, ValidationError } from '../middleware/errorHandler.js';
import { isLockedExpense } from '../utils/expenseRules.util.js';

export const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;

/** The formats accepted, recognised by their first bytes rather than a claimed type. */
const SIGNATURES: ReadonlyArray<readonly [string, Buffer]> = [
  ['image/png', Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])],
  ['image/jpeg', Buffer.from([0xff, 0xd8, 0xff])],
  ['application/pdf', Buffer.from('%PDF-')]
];

const typeOf = (data: Buffer): string | undefined =>
  SIGNATURES.find(([, signature]) => data.subarray(0, signature.length).equals(signature))?.[0];

/** Multer reads the name as Latin-1; a browser sends UTF-8. */
const cleanName = (original: string): string => {
  const name = Buffer.from(original, 'latin1').toString('utf8')
    // eslint-disable-next-line no-control-regex -- stripping them is the point
    .replace(/[\u0000-\u001f\u007f/\\"]/g, '')
    .trim();
  return name.slice(-200) || 'receipt';
};

const METADATA = 'id, expense_id, filename, content_type, size, sha256, created_at';

export class ReceiptService {
  private async requireExpense(expenseId: number) {
    const expense = await expenseService.getExpenseById(expenseId);
    if (!expense) throw new NotFoundError('Expense');
    return expense;
  }

  async list(expenseId: number): Promise<ExpenseReceipt[]> {
    await this.requireExpense(expenseId);
    return databaseService.getMany<ExpenseReceipt>(
      `SELECT ${METADATA} FROM expense_receipts WHERE expense_id = ? ORDER BY id`,
      [expenseId]
    );
  }

  async add(expenseId: number, file: { originalname: string; buffer: Buffer }): Promise<ExpenseReceipt> {
    await this.requireExpense(expenseId);

    const contentType = typeOf(file.buffer);
    if (!contentType) throw new ValidationError('A receipt must be a JPEG, PNG or PDF file');
    if (file.buffer.length > MAX_RECEIPT_BYTES) throw new ValidationError('A receipt can be at most 10 MB');

    const result = await databaseService.executeQuery(
      `INSERT INTO expense_receipts (expense_id, filename, content_type, size, sha256, data, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ${databaseService.dialect.now()})`,
      [
        expenseId, cleanName(file.originalname), contentType, file.buffer.length,
        createHash('sha256').update(file.buffer).digest('hex'),
        // SQLParameter has no binary member; both drivers bind a Buffer as a BLOB.
        file.buffer as unknown as string
      ]
    );
    return this.describe(expenseId, Number(result.lastInsertRowid));
  }

  private async describe(expenseId: number, id: number): Promise<ExpenseReceipt> {
    const receipt = await databaseService.getOne<ExpenseReceipt>(
      `SELECT ${METADATA} FROM expense_receipts WHERE id = ? AND expense_id = ?`,
      [id, expenseId]
    );
    if (!receipt) throw new NotFoundError('Receipt');
    return receipt;
  }

  async read(expenseId: number, id: number): Promise<ExpenseReceipt & { data: Buffer }> {
    const receipt = await databaseService.getOne<ExpenseReceipt & { data: Buffer }>(
      `SELECT ${METADATA}, data FROM expense_receipts WHERE id = ? AND expense_id = ?`,
      [id, expenseId]
    );
    if (!receipt) throw new NotFoundError('Receipt');
    return receipt;
  }

  async remove(expenseId: number, id: number): Promise<ExpenseReceipt> {
    const expense = await this.requireExpense(expenseId);
    const receipt = await this.describe(expenseId, id);
    if (isLockedExpense(expense.status)) {
      throw new AppError(`Receipts cannot be removed from an ${expense.status} expense`, 409);
    }
    await databaseService.executeQuery('DELETE FROM expense_receipts WHERE id = ?', [id]);
    return receipt;
  }
}

export const receiptService = new ReceiptService();
