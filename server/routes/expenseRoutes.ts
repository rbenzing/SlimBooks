// Expense routes for Slimbooks API
// Handles all expense-related endpoints

import { Router, type Request, type Response } from 'express';
import { type BulkImportExpensesRequest, type BulkImportResult, type ExpenseRequest } from '../types/api.types.js';
import {
  getAllExpenses,
  getExpenseById,
  createExpense,
  updateExpense,
  deleteExpense,
  getExpenseStats,
  getExpenseCategories,
  getExpensesByDateRange
} from '../controllers/index.js';
import { bulkDeleteExpenses, bulkUpdateExpenses } from '../controllers/expenseController.js';
import { body } from 'express-validator';
import {
  requireAuth,
  validateRequest,
  validationSets
} from '../middleware/index.js';
import { auditRecords } from '../middleware/auditRecords.js';
import multer from 'multer';
import { addReceipt, downloadReceipt, listReceipts, removeReceipt } from '../controllers/receiptController.js';
import { MAX_RECEIPT_BYTES } from '../services/ReceiptService.js';

const router: Router = Router();

const receiptUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_RECEIPT_BYTES, files: 1 }
});

// All expense routes require authentication
router.use(requireAuth);
router.use(auditRecords('expense'));

// Get all expenses
router.get('/', getAllExpenses);

// Get expense statistics
router.get('/stats', getExpenseStats);

// Get expense categories
router.get('/categories', getExpenseCategories);

// Get expenses by date range
router.get('/date-range', getExpensesByDateRange);

// Get expense by ID
router.get('/:id', 
  validationSets.updateExpense.slice(0, 1), // Just ID validation
  validateRequest,
  getExpenseById
);

// Receipts of one expense
router.get('/:id/receipts', listReceipts);
router.post('/:id/receipts', receiptUpload.single('receipt'), addReceipt);
router.get('/:id/receipts/:receiptId', downloadReceipt);
router.delete('/:id/receipts/:receiptId', removeReceipt);

// Create new expense
router.post('/', 
  validationSets.createExpense,
  validateRequest,
  createExpense
);

// Update expense
router.put('/:id', 
  validationSets.updateExpense,
  validateRequest,
  updateExpense
);

// Delete expense
router.delete('/:id', 
  validationSets.updateExpense.slice(0, 1), // Just ID validation
  validateRequest,
  deleteExpense
);

// Bulk delete and update, used by the expense list's multi-select
router.post('/bulk-delete', bulkDeleteExpenses);

router.post('/bulk-update',
  // Same trimming and limits a single edit applies.
  body('updates.category').optional().trim().isLength({ min: 1, max: 50 }).withMessage('Category must be between 1 and 50 characters'),
  body('updates.vendor').optional().trim().isLength({ min: 1, max: 100 }).withMessage('Vendor must be between 1 and 100 characters'),
  validateRequest,
  bulkUpdateExpenses
);

// Bulk import expenses
router.post('/bulk-import',
  requireAuth,
  async (req: Request, res: Response) => {
    try {
      const { expenses } = req.body as BulkImportExpensesRequest;

      if (!expenses || !Array.isArray(expenses)) {
        res.status(400).json({
          success: false,
          error: 'Expenses array is required'
        });
        return;
      }

      let successCount = 0;
      let errorCount = 0;
      const errors: string[] = [];
      const importedDays: string[] = [];

      // Import the expense service
      const { expenseService } = await import('../services/ExpenseService.js');

      for (let i = 0; i < expenses.length; i++) {
        const expenseData = expenses[i] as ExpenseRequest;
        try {
          // Use the expense service directly instead of the controller
          await expenseService.createExpense(expenseData);
          successCount++;
          if (expenseData.date) importedDays.push(expenseData.date);
        } catch (error) {
          errorCount++;
          const errorMessage = (error as Error).message;
          errors.push(`Expense ${i + 1}: ${errorMessage}`);
        }
      }

      const span = importedDays.length > 0
        ? {
            earliest: importedDays.reduce((a, b) => (a < b ? a : b)),
            latest: importedDays.reduce((a, b) => (a > b ? a : b))
          }
        : null;

      const data: BulkImportResult = { imported: successCount, failed: errorCount, errors, span };

      // 200 even when every row failed. An all-failed import is a business
      // outcome this response explains, not a transport error, and
      // authenticatedFetch throws on any non-ok status (http.util.ts:76) after
      // consuming the body to build its message — so a 422 here would reach the
      // panel as an unrecoverable error toast, hiding the very row errors the
      // user needs. `success` carries the verdict.
      res.json({
        success: successCount > 0,
        data,
        message: `Import completed: ${successCount} expenses imported, ${errorCount} failed`
      });
    } catch (error) {
      console.error('Bulk import error:', error);
      res.status(500).json({
        success: false,
        error: 'Failed to import expenses'
      });
    }
  }
);

export default router;