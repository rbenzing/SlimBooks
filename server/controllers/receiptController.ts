// HTTP handlers for the receipts of one expense.

import type { Request, Response } from 'express';
import { asyncHandler } from '../middleware/index.js';
import { NotFoundError, ValidationError } from '../middleware/errorHandler.js';
import { receiptService } from '../services/ReceiptService.js';
import type { ExpenseReceipt } from '../types/index.js';

const idFrom = (value: unknown): number => {
  const id = Number(value);
  if (!Number.isInteger(id) || id <= 0) throw new NotFoundError('Receipt');
  return id;
};

/** What the audit trail keeps about a receipt that was added or removed. */
const audited = (res: Response, receipt: ExpenseReceipt): void => {
  const { id, filename, size, sha256 } = receipt;
  res.locals.auditSent = { receipt: { id, filename, size, sha256 } };
};

export const listReceipts = asyncHandler(async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  res.json({ success: true, data: await receiptService.list(idFrom(req.params.id)) });
});

export const addReceipt = asyncHandler(async (req: Request<{ id: string }>, res: Response): Promise<void> => {
  if (!req.file) throw new ValidationError('No file uploaded');

  const receipt = await receiptService.add(idFrom(req.params.id), req.file);
  audited(res, receipt);
  res.status(201).json({ success: true, data: receipt });
});

export const downloadReceipt = asyncHandler(async (req: Request<{ id: string; receiptId: string }>, res: Response): Promise<void> => {
  const receipt = await receiptService.read(idFrom(req.params.id), idFrom(req.params.receiptId));

  // A download in a sandbox: an uploaded file never runs in the app's origin.
  res.attachment(receipt.filename);
  res.setHeader('Content-Type', receipt.content_type);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Content-Security-Policy', 'sandbox');
  res.setHeader('Cache-Control', 'private, no-store');
  res.send(Buffer.from(receipt.data));
});

export const removeReceipt = asyncHandler(async (req: Request<{ id: string; receiptId: string }>, res: Response): Promise<void> => {
  const receipt = await receiptService.remove(idFrom(req.params.id), idFrom(req.params.receiptId));
  audited(res, receipt);
  res.json({ success: true });
});
