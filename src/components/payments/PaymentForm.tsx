import React, { useState, useMemo } from 'react';
import { ArrowLeft, Search, X } from 'lucide-react';
import Modal from '@/components/ui/modal.cpt';
import { useFormNavigation } from '@/hooks/useFormNavigation';
import { themeClasses, getButtonClasses } from '@/utils/themeUtils.util';
import { authenticatedFetch } from '@/utils/api';
import { type Payment, type PaymentFormProps } from '@/types';
import { type Invoice } from '@/types';
import { FormattedCurrency } from '@/components/ui/FormattedCurrency';
import { useCurrency } from '@/hooks/useCurrency.hook';
import { useSingleFlight } from '@/hooks/useSingleFlight.hook';
import { toCalendarDay } from '@/utils/data';
import { getInvoiceTotal } from '@/utils/business/invoice.util';

export const PaymentForm: React.FC<PaymentFormProps> = ({ 
  payment, 
  onSave, 
  onCancel, 
  preselectedInvoiceId,
  preselectedClientName,
  preselectedAmount
}) => {
  const [formData, setFormData] = useState({
    date: payment?.date || toCalendarDay(new Date()),
    client_name: payment?.client_name || preselectedClientName || '',
    invoice_id: payment?.invoice_id?.toString() || preselectedInvoiceId?.toString() || '',
    amount: payment?.amount?.toString() || preselectedAmount?.toString() || '',
    method: payment?.method || 'bank_transfer' as const,
    reference: payment?.reference || '',
    description: payment?.description || '',
    status: payment?.status || 'received' as const,
    refunded_date: payment?.refunded_date || '',
    not_income: !!payment?.not_income
  });

  const { symbol } = useCurrency();
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [showInvoiceSearch, setShowInvoiceSearch] = useState(false);
  const [invoiceSearchTerm, setInvoiceSearchTerm] = useState('');
  const [loadingInvoices, setLoadingInvoices] = useState(false);

  const originalFormData = useMemo(() => ({
    date: payment?.date || toCalendarDay(new Date()),
    client_name: payment?.client_name || preselectedClientName || '',
    invoice_id: payment?.invoice_id?.toString() || preselectedInvoiceId?.toString() || '',
    amount: payment?.amount?.toString() || preselectedAmount?.toString() || '',
    method: payment?.method || 'bank_transfer' as const,
    reference: payment?.reference || '',
    description: payment?.description || '',
    status: payment?.status || 'received' as const,
    refunded_date: payment?.refunded_date || '',
    not_income: !!payment?.not_income
  }), [payment, preselectedInvoiceId, preselectedClientName, preselectedAmount]);

  // Track if form has been modified
  const isDirty = JSON.stringify(formData) !== JSON.stringify(originalFormData);
  
  const { confirmNavigation, NavigationGuard } = useFormNavigation({
    isDirty,
    isEnabled: true,
    entityType: 'payment',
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

  // The server has no invoice search; the list is filtered here.
  const loadInvoices = async () => {
    try {
      setLoadingInvoices(true);
      const response = await authenticatedFetch('/api/invoices');
      const data = await response.json();
      
      if (data.success) {
        setInvoices(data.data.invoices || []);
      }
    } catch (error) {
      console.error('Error loading invoices:', error);
    } finally {
      setLoadingInvoices(false);
    }
  };

  const [save, isSaving] = useSingleFlight(onSave);

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    
    const paymentData = {
      date: formData.date,
      client_name: formData.client_name,
      // Sent even when empty: a key left out keeps the stored value.
      invoice_id: formData.invoice_id ? parseInt(formData.invoice_id) : null,
      amount: parseFloat(formData.amount),
      method: formData.method,
      reference: formData.reference,
      description: formData.description,
      status: formData.status,
      not_income: !formData.invoice_id && formData.not_income,
      // A new refund is dated today, here. An old one with no date keeps none.
      ...(formData.status === 'refunded' && (formData.refunded_date || payment?.status !== 'refunded') &&
        { refunded_date: formData.refunded_date || toCalendarDay(new Date()) })
    };
    
    save(paymentData);
  };

  const selectInvoice = (invoice: Invoice) => {
    setFormData({
      ...formData,
      invoice_id: invoice.id.toString(),
      client_name: invoice.client_name || formData.client_name,
      amount: getInvoiceTotal(invoice).toString(),
      description: `Payment for ${invoice.invoice_number}`
    });
    setShowInvoiceSearch(false);
    setInvoiceSearchTerm('');
  };

  const clearInvoice = () => {
    setFormData({
      ...formData,
      invoice_id: ''
    });
  };

  const getSelectedInvoice = () => {
    if (!formData.invoice_id) return null;
    return invoices.find(inv => inv.id.toString() === formData.invoice_id);
  };

  const filteredInvoices = invoices.filter(invoice =>
    invoice.invoice_number.toLowerCase().includes(invoiceSearchTerm.toLowerCase()) ||
    (invoice.client_name && invoice.client_name.toLowerCase().includes(invoiceSearchTerm.toLowerCase()))
  );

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
              {payment ? 'Edit Payment' : 'Add New Payment'}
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
                  Client Name *
                </label>
                <input
                  type="text"
                  required
                  className={themeClasses.input}
                  value={formData.client_name}
                  onChange={(e) => setFormData({ ...formData, client_name: e.target.value })}
                  placeholder="e.g., John Smith, Acme Corp"
                />
              </div>

              <div>
                <label className={themeClasses.label}>
                  Payment Method *
                </label>
                <select
                  required
                  className={themeClasses.select}
                  value={formData.method}
                  onChange={(e) => setFormData({ ...formData, method: e.target.value as Payment['method'] })}
                >
                  <option value="cash">Cash</option>
                  <option value="check">Check</option>
                  <option value="bank_transfer">Bank Transfer</option>
                  <option value="credit_card">Credit Card</option>
                  <option value="paypal">PayPal</option>
                  {payment?.method === 'stripe' && <option value="stripe">Stripe</option>}
                  <option value="other">Other</option>
                </select>
              </div>

              {/* Invoice Selection */}
              <div>
                <label className={themeClasses.label}>
                  Invoice (Optional)
                </label>
                {!formData.invoice_id ? (
                  <button
                    type="button"
                    onClick={() => {
                      setShowInvoiceSearch(true);
                      loadInvoices();
                    }}
                    className={`${themeClasses.input} text-left text-muted-foreground hover:text-foreground`}
                  >
                    <Search className="inline h-4 w-4 mr-2" />
                    Link to an invoice (optional)
                  </button>
                ) : (
                  <div className="flex items-center justify-between p-3 bg-muted/30 rounded-lg border border-border">
                    <div className="flex items-center">
                      <span className="text-sm text-foreground">
                        {getSelectedInvoice()?.invoice_number || `Invoice #${formData.invoice_id}`}
                        {getSelectedInvoice()?.client_name && (
                          <span className="text-muted-foreground ml-2">
                            - {getSelectedInvoice()?.client_name}
                          </span>
                        )}
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={clearInvoice}
                      className="text-red-600 hover:text-red-800 dark:text-red-400 dark:hover:text-red-300"
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>
                )}
              </div>

              {/* Invoice Search Modal */}
              <Modal
                open={showInvoiceSearch}
                onClose={() => setShowInvoiceSearch(false)}
                title="Select Invoice"
                size="2xl"
              >
                <div className="p-4 border-b border-border">
                  <div className="relative">
                    <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                    <input
                      type="text"
                      placeholder="Search invoices..."
                      className={`${themeClasses.input} pl-10`}
                      value={invoiceSearchTerm}
                      onChange={(e) => setInvoiceSearchTerm(e.target.value)}
                    />
                  </div>
                </div>

                <div className="max-h-96 overflow-y-auto">
                  {loadingInvoices ? (
                    <div className="p-8 text-center text-muted-foreground">Loading...</div>
                  ) : filteredInvoices.length === 0 ? (
                    <div className="p-8 text-center text-muted-foreground">
                      {invoiceSearchTerm ? 'No invoices match your search' : 'No invoices found'}
                    </div>
                  ) : (
                    filteredInvoices.map((invoice) => (
                      <button
                        key={invoice.id}
                        type="button"
                        onClick={() => selectInvoice(invoice)}
                        className="w-full p-4 text-left hover:bg-muted/50 border-b border-border last:border-b-0"
                      >
                        <div className="flex justify-between items-start">
                          <div>
                            <div className="font-medium text-foreground">
                              {invoice.invoice_number}
                            </div>
                            {invoice.client_name && (
                              <div className="text-sm text-muted-foreground">
                                {invoice.client_name}
                              </div>
                            )}
                          </div>
                          <div className="text-right">
                            <div className="font-medium text-foreground">
                              <FormattedCurrency amount={getInvoiceTotal(invoice)} />
                            </div>
                            <div className="text-sm text-muted-foreground capitalize">
                              {invoice.status}
                            </div>
                          </div>
                        </div>
                      </button>
                    ))
                  )}
                </div>
              </Modal>

              <div>
                <label className={themeClasses.label}>
                  Reference Number
                </label>
                <input
                  type="text"
                  className={themeClasses.input}
                  value={formData.reference}
                  onChange={(e) => setFormData({ ...formData, reference: e.target.value })}
                  placeholder="e.g., Check #1234, Transaction ID"
                />
              </div>

              <div>
                <label className={themeClasses.label}>
                  Status
                </label>
                <select
                  className={themeClasses.select}
                  value={formData.status}
                  onChange={(e) => setFormData({ ...formData, status: e.target.value as Payment['status'] })}
                >
                  <option value="received">Received</option>
                  <option value="pending">Pending</option>
                  <option value="failed">Failed</option>
                  <option value="refunded">Refunded</option>
                </select>
              </div>

              {formData.status === 'refunded' && (
                <div>
                  <label className={themeClasses.label}>
                    Refund Date
                  </label>
                  <input
                    type="date"
                    className={themeClasses.dateInput}
                    min={formData.date}
                    value={formData.refunded_date}
                    onChange={(e) => setFormData({ ...formData, refunded_date: e.target.value })}
                  />
                </div>
              )}

              {!formData.invoice_id && (
                <label className={`flex items-start gap-2 text-sm ${themeClasses.bodyText}`}>
                  <input
                    type="checkbox"
                    className="mt-1"
                    checked={formData.not_income}
                    onChange={(e) => setFormData({ ...formData, not_income: e.target.checked })}
                  />
                  <span>
                    Not a sale: your own money, a loan or a transfer. It is kept, but not counted as income.
                  </span>
                </label>
              )}

              <div>
                <label className={themeClasses.label}>
                  Description
                </label>
                <textarea
                  rows={3}
                  className={themeClasses.textarea}
                  value={formData.description}
                  onChange={(e) => setFormData({ ...formData, description: e.target.value })}
                  placeholder="Brief description or notes about the payment"
                />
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
                  {payment ? 'Update Payment' : 'Save Payment'}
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