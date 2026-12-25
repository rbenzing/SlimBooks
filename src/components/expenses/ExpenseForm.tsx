
import React, { useState } from 'react';
import { ArrowLeft, Upload, X, Receipt } from 'lucide-react';
import { useFormNavigation } from '@/hooks/useFormNavigation';
import { themeClasses, getButtonClasses } from '@/utils/themeUtils.util';
import { useCurrency } from '@/hooks/useCurrency.hook';
import { toCalendarDay } from '@/utils/data';
import { describeTaxTreatment } from '@shared/scheduleC.util';
import { toast } from 'sonner';
import { ReceiptList } from './ReceiptList';
import { useSingleFlight } from '@/hooks/useSingleFlight.hook';
import { EXPENSE_CATEGORIES, EXPENSE_STATUSES, type ExpenseStatus, type ExpenseFormProps } from '@/types';

const RECEIPT_TYPES = ['image/jpeg', 'image/png', 'application/pdf'];
const MAX_RECEIPT_BYTES = 10 * 1024 * 1024;

const buildFormData = (expense: ExpenseFormProps['expense']) => ({
  date: expense?.date || toCalendarDay(new Date()),
  vendor: expense?.vendor || '',
  category: expense?.category || 'Office Supplies',
  amount: expense?.amount?.toString() || '',
  description: expense?.description || '',
  status: expense?.status || 'pending' as const
});

export const ExpenseForm: React.FC<ExpenseFormProps> = ({ expense, onSave, onCancel }) => {
  const [formData, setFormData] = useState(() => buildFormData(expense));
  const { symbol } = useCurrency();
  // An older or imported category stays on offer, so editing never changes it unasked.
  const categories: string[] = expense?.category && !(EXPENSE_CATEGORIES as string[]).includes(expense.category)
    ? [...EXPENSE_CATEGORIES, expense.category]
    : EXPENSE_CATEGORIES;

  const [receipts, setReceipts] = useState<File[]>([]);
  const [originalFormData, setOriginalFormData] = useState(() => buildFormData(expense));
  const [previousExpense, setPreviousExpense] = useState(expense);

  // Re-baseline the dirty check whenever a different expense is supplied
  if (expense !== previousExpense) {
    setPreviousExpense(expense);
    setOriginalFormData(buildFormData(expense));
  }

  // Track if form has been modified
  const isDirty = receipts.length > 0 || JSON.stringify(formData) !== JSON.stringify(originalFormData);
  
  const { confirmNavigation, NavigationGuard } = useFormNavigation({
    isDirty,
    isEnabled: true,
    entityType: 'expense',
    onCancel
  });

  const handleCancel = () => {
    if (!isDirty) {
      onCancel();
      return;
    }

    // Show confirmation dialog if form is dirty
    confirmNavigation('cancel');
  };

  const [save, isSaving] = useSingleFlight(onSave);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    
    const expenseData = {
      date: formData.date,
      vendor: formData.vendor,
      category: formData.category,
      amount: parseFloat(formData.amount),
      description: formData.description,
      status: formData.status
    };
    
    save(expenseData, receipts);
  };

  const handleFileUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const chosen = Array.from(e.target.files ?? []).filter(file => {
      if (!RECEIPT_TYPES.includes(file.type)) {
        toast.error(`${file.name} is not a JPEG, PNG or PDF file`);
        return false;
      }
      if (file.size > MAX_RECEIPT_BYTES) {
        toast.error(`${file.name} is larger than 10 MB`);
        return false;
      }
      return true;
    });
    setReceipts(current => [...current, ...chosen]);
    // So the same file can be chosen again after being taken off the list.
    e.target.value = '';
  };

  return (
    <div className={themeClasses.page}>
      <div className={themeClasses.pageContainer}>
        <div className="max-w-2xl mx-auto">
          {/* Header */}
          <div className={themeClasses.sectionHeader}>
            <button
              onClick={handleCancel}
              className="flex items-center text-muted-foreground hover:text-foreground mr-4"
            >
              <ArrowLeft className="h-5 w-5 mr-1" />
              Back
            </button>
            <h1 className={themeClasses.sectionTitle}>
              {expense ? 'Edit Expense' : 'Add New Expense'}
            </h1>
          </div>

          {/* Form */}
          <div className={themeClasses.card}>
            <form onSubmit={handleSubmit} className="space-y-6">
            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div>
                <label className={themeClasses.label}>
                  Date *
                </label>
                <input
                  type="date"
                  required
                  className={themeClasses.dateInput}
                  value={formData.date}
                  onChange={(e) => setFormData({ ...formData, date: e.target.value })}
                />
              </div>

              <div>
                <label className={themeClasses.label}>
                  Amount *
                </label>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 transform -translate-y-1/2 text-muted-foreground">{symbol}</span>
                  <input
                    type="number"
                    step="0.01"
                    required
                    className={`${themeClasses.input} pl-8`}
                    value={formData.amount}
                    onChange={(e) => setFormData({ ...formData, amount: e.target.value })}
                    placeholder="0.00"
                  />
                </div>
              </div>
            </div>

            <div>
              <label className={themeClasses.label}>
                Merchant/Vendor *
              </label>
              <input
                type="text"
                required
                className={themeClasses.input}
                value={formData.vendor}
                onChange={(e) => setFormData({ ...formData, vendor: e.target.value })}
                placeholder="e.g., Office Depot, Starbucks"
              />
            </div>

            <div>
              <label className={themeClasses.label}>
                Category *
              </label>
              <select
                required
                className={themeClasses.select}
                value={formData.category}
                onChange={(e) => setFormData({ ...formData, category: e.target.value })}
              >
                {categories.map(category => (
                  <option key={category} value={category}>{category}</option>
                ))}
              </select>
              <p className="mt-1 text-sm text-muted-foreground">{describeTaxTreatment(formData.category, Number(formData.date.slice(0, 4)) || undefined)}</p>
            </div>

            <div>
              <label className={themeClasses.label}>
                Status
              </label>
              <select
                className={themeClasses.select}
                value={formData.status}
                onChange={(e) => setFormData({ ...formData, status: e.target.value as ExpenseStatus })}
              >
                {EXPENSE_STATUSES.map(status => (
                  <option key={status} value={status}>
                    {status.charAt(0).toUpperCase() + status.slice(1)}
                  </option>
                ))}
              </select>
            </div>

            <div>
              <label className={themeClasses.label}>
                Description
              </label>
              <textarea
                rows={3}
                className={themeClasses.textarea}
                value={formData.description}
                onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                placeholder="Brief description of the expense"
              />
            </div>

            {/* Receipts */}
            <div className="space-y-3">
              <label className={themeClasses.label}>
                Receipts
              </label>
              {expense && (
                <ReceiptList
                  expenseId={expense.id}
                  canRemove={expense.status !== 'approved' && expense.status !== 'reimbursed'}
                />
              )}
              {receipts.map((file, index) => (
                <div key={`${file.name}-${index}`} className="flex items-center justify-between p-3 bg-muted/30 rounded-lg border border-border">
                  <div className="flex items-center">
                    <Receipt className="h-5 w-5 text-muted-foreground mr-2" />
                    <span className="text-sm text-foreground">{file.name}</span>
                  </div>
                  <button
                    type="button"
                    aria-label={`Do not attach ${file.name}`}
                    onClick={() => setReceipts(current => current.filter((_, other) => other !== index))}
                    className="text-red-600 hover:text-red-800 dark:text-red-400 dark:hover:text-red-300"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>
              ))}
              <div className="border-2 border-dashed border-border rounded-lg p-6 text-center bg-muted/30">
                <Upload className="h-8 w-8 text-muted-foreground mx-auto mb-2" />
                <p className="text-sm text-muted-foreground mb-2">JPEG, PNG or PDF, up to 10 MB each</p>
                <label className={`cursor-pointer ${getButtonClasses('primary')}`}>
                  Choose Files
                  <input
                    type="file"
                    multiple
                    accept={RECEIPT_TYPES.join(',')}
                    onChange={handleFileUpload}
                    className="hidden"
                  />
                </label>
              </div>
            </div>

            {/* Form Actions */}
            <div className="flex justify-end space-x-4 pt-4">
              <button
                type="button"
                onClick={handleCancel}
                className={getButtonClasses('secondary')}
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSaving}
                className={getButtonClasses('primary')}
              >
                {expense ? 'Update Expense' : 'Save Expense'}
              </button>
            </div>
          </form>
          </div>
        </div>
      </div>

      <NavigationGuard />
    </div>
  );
};
