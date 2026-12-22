import React, { useEffect, useState } from 'react';
import { Download, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { authenticatedFetch } from '@/utils/api';
import type { ExpenseReceipt } from '@/types';

interface ReceiptListProps {
  expenseId: number;
  canRemove: boolean;
}

const sizeOf = (bytes: number): string =>
  bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

/** The files already attached to a saved expense. */
export const ReceiptList: React.FC<ReceiptListProps> = ({ expenseId, canRemove }) => {
  const [receipts, setReceipts] = useState<ExpenseReceipt[] | null>(null);
  const url = `/api/expenses/${expenseId}/receipts`;

  useEffect(() => {
    let current = true;
    const load = async () => {
      try {
        const body = await (await authenticatedFetch(url)).json();
        if (current) setReceipts(body.data);
      } catch (error) {
        console.error('Error loading receipts:', error);
        toast.error('Failed to load receipts');
      }
    };
    load();
    return () => { current = false; };
  }, [url]);

  // A link cannot carry the sign-in, so the file is fetched and then saved.
  const download = async (receipt: ExpenseReceipt) => {
    try {
      const blob = await (await authenticatedFetch(`${url}/${receipt.id}`)).blob();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = receipt.filename;
      link.click();
      URL.revokeObjectURL(link.href);
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to download the receipt');
    }
  };

  const remove = async (receipt: ExpenseReceipt) => {
    if (!confirm(`Remove ${receipt.filename}? This cannot be undone.`)) return;
    try {
      await authenticatedFetch(`${url}/${receipt.id}`, { method: 'DELETE' });
      setReceipts(current => current!.filter(other => other.id !== receipt.id));
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to remove the receipt');
    }
  };

  if (receipts === null) return <p className="text-sm text-muted-foreground">Loading receipts...</p>;
  if (receipts.length === 0) return <p className="text-sm text-muted-foreground">No receipt attached</p>;

  return (
    <ul className="space-y-2">
      {receipts.map(receipt => (
        <li key={receipt.id} className="flex items-center justify-between p-2 bg-muted/30 rounded-lg border border-border">
          <button
            type="button"
            onClick={() => download(receipt)}
            className="flex items-center text-sm text-foreground hover:underline"
          >
            <Download className="h-4 w-4 mr-2" />
            {receipt.filename}
            <span className="ml-2 text-muted-foreground">{sizeOf(receipt.size)}</span>
          </button>
          {canRemove && (
            <button
              type="button"
              onClick={() => remove(receipt)}
              aria-label={`Remove ${receipt.filename}`}
              className="text-red-600 hover:text-red-800 dark:text-red-400 dark:hover:text-red-300"
            >
              <Trash2 className="h-4 w-4" />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
};
