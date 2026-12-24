// Expense component-related types and interfaces

import { type Expense, type ExpenseFormData } from '@/types/domain/expense.types';

// ExpenseViewModal component props
export interface ExpenseViewModalProps {
  expense: Expense | null;
  isOpen: boolean;
  onClose: () => void;
}

// ExpenseForm component props
export interface ExpenseFormProps {
  expense?: Expense | null;
  /** `receipts` are the newly chosen files, to attach once the expense exists. */
  onSave: (expenseData: ExpenseFormData, receipts: File[]) => void | Promise<void>;
  onCancel: () => void;
}

// ExpensesList component props
export interface ExpensesListProps {
  expenses: Expense[];
  onEditExpense: (expense: Expense) => void;
  onDeleteExpense: (id: number) => void;
  onViewExpense: (expense: Expense) => void;
  onBulkDelete?: (ids: number[]) => void;
  onBulkCategorize?: (ids: number[], category: string) => void;
  onBulkChangeVendor?: (ids: number[], vendor: string) => void;
  categories?: string[];
}