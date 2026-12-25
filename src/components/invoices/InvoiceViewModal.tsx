
import { toast } from 'sonner';
import React, { useState } from 'react';
import { Download, DollarSign, Link2Off } from 'lucide-react';
import { invoiceService } from '@/services/invoices.svc';
import { formatLocality } from '@/utils/formatting';
import Modal from '@/components/ui/modal.cpt';
import { getStatusColor } from '@/utils/themeUtils.util';
import { formatDateSync } from '@/components/ui/FormattedDate';
import { FormattedCurrency } from '@/components/ui/FormattedCurrency';
import { pdfService } from '@/services/pdf.svc';
import { useCompanySettings } from '@/hooks/useSettings.hook';
import { useRuntimeConfig } from '@/hooks/useRuntimeConfig.hook';
import { useInvoiceTemplate } from '@/hooks/useInvoiceTemplate.hook';
import { getTemplateStyles } from '@/utils/business/invoiceTemplate.util';
import { getInvoiceTotal, parseLineItems } from '@/utils/business/invoice.util';
import type { Invoice, InvoiceItem } from '@/types';

interface InvoiceViewModalProps {
  invoice: Invoice | null;
  isOpen: boolean;
  onClose: () => void;
  onMarkAsPaid?: (invoice: Invoice) => void;
}

export const InvoiceViewModal: React.FC<InvoiceViewModalProps> = ({ invoice, isOpen, onClose, onMarkAsPaid }) => {
  const { settings: companySettings, isLoading: companySettingsLoading } = useCompanySettings();
  const { data: runtimeConfig } = useRuntimeConfig();
  const pdfEnabled = runtimeConfig?.features.pdf === true;
  const [isGeneratingPDF, setIsGeneratingPDF] = useState(false);

  // Helper function to clean up stored client address that may contain "null" values
  const cleanClientAddress = (address: string) => {
    if (!address) return '';

    // Remove "null" strings and clean up the address
    const cleanedAddress = address
      .split(',')
      .map(part => part.trim())
      .filter(part => part && part !== 'null' && part !== 'undefined')
      .join(', ');

    return cleanedAddress || '';
  };

  // Handle line items - create from description if none exist
  let lineItems: InvoiceItem[] = [];
  let taxAmount = 0;
  let shippingAmount = 0;
  let subtotal = 0;

  if (invoice) {
    lineItems = parseLineItems(invoice.line_items);

    // If no line items exist, create one from the description and amount
    if (lineItems.length === 0 && invoice.description) {
      lineItems = [{
        id: 1,
        description: invoice.description,
        quantity: 1,
        unit_price: invoice.amount,
        total: invoice.amount
      }];
    }

    taxAmount = invoice.tax_amount || 0;
    shippingAmount = invoice.shipping_amount || 0;
    subtotal = invoice.amount;
  }

  const styles = getTemplateStyles(useInvoiceTemplate(isOpen));

  const handleDownloadPDF = async () => {
    if (!invoice) return;

    setIsGeneratingPDF(true);
    try {
      // For authenticated users, use the direct invoice PDF method
      await pdfService.downloadInvoicePDF(
        invoice.id,
        invoice.invoice_number
      );
    } catch (error) {
      console.error('Error downloading PDF:', error);

      // Interpolating a server-supplied message into innerHTML made this an
      // injection sink; the app already has a toast for exactly this.
      const errorMessage =
        error instanceof Error ? error.message : 'Failed to generate PDF. Please try again.';
      toast.error(`PDF generation failed: ${errorMessage}`);
    } finally {
      setIsGeneratingPDF(false);
    }
  };

  const handleRevokeLinks = async () => {
    if (!invoice) return;
    if (!confirm('Every link to this invoice that has been sent will stop working. Revoke them?')) return;

    try {
      await invoiceService.revokePublicLinks(invoice.id);
      toast.success('Links revoked. Send the invoice again to give a new one.');
    } catch (error) {
      toast.error(`Could not revoke the links: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  };

  // Withheld while company settings are loading: the invoice body itself
  // hasn't rendered yet, so these actions would be reachable with nothing to act on.
  const showMarkAsPaid = Boolean(!companySettingsLoading && invoice && onMarkAsPaid && invoice.status !== 'paid');
  const showDownloadPdf = Boolean(!companySettingsLoading && invoice && pdfEnabled);

  const showRevokeLinks = Boolean(!companySettingsLoading && invoice);

  return (
    <Modal
      open={isOpen}
      onClose={onClose}
      title="Invoice Preview"
      size="5xl"
      footer={
        showMarkAsPaid || showDownloadPdf || showRevokeLinks ? (
          <>
            {showRevokeLinks && (
              <button
                onClick={handleRevokeLinks}
                className="flex items-center justify-center px-3 py-2 border border-border text-foreground rounded-lg hover:bg-muted transition-colors text-sm"
              >
                <Link2Off className="h-4 w-4 mr-2" />
                Revoke shared links
              </button>
            )}
            {showMarkAsPaid && invoice && onMarkAsPaid && (
              <button
                onClick={() => onMarkAsPaid(invoice)}
                className="flex items-center justify-center px-3 py-2 bg-green-600 text-white rounded-lg hover:bg-green-700 transition-colors text-sm"
              >
                <DollarSign className="h-4 w-4 mr-2" />
                Mark as Paid
              </button>
            )}
            {showDownloadPdf && (
              <button
                onClick={handleDownloadPDF}
                disabled={isGeneratingPDF}
                className="flex items-center justify-center px-3 py-2 bg-primary text-primary-foreground rounded-lg hover:bg-primary/90 transition-colors disabled:opacity-50 disabled:cursor-not-allowed text-sm"
              >
                <Download className="h-4 w-4 mr-2" />
                {isGeneratingPDF ? 'Generating...' : 'Download PDF'}
              </button>
            )}
          </>
        ) : undefined
      }
    >
      {companySettingsLoading ? (
        <div className="text-foreground">Loading company settings...</div>
      ) : invoice ? (
        <div className={`p-8 ${styles.companySection}`}>
          {/* Company Header with Branding */}
          <div className={`p-6 mb-6 ${styles.invoiceHeader}`}>
            <div className="flex justify-between items-start">
              <div className="flex items-center space-x-4">
                {companySettings.brandingImage && (
                  <div className="w-16 h-16 bg-white/20 rounded-lg border-2 border-white/30 overflow-hidden">
                    <img src={companySettings.brandingImage} alt="Company Logo" className="w-full h-full object-cover" />
                  </div>
                )}
                <div>
                  <h1 className={`text-2xl font-bold ${styles.title}`}>{companySettings.companyName}</h1>
                  <p className={`${styles.accent} text-sm`}>{companySettings.address}</p>
                  <p className={`${styles.accent} text-sm`}>{formatLocality(companySettings)}</p>
                </div>
              </div>
              <div className="text-right">
                <h3 className={`text-3xl font-bold mb-2 ${styles.title}`}>INVOICE</h3>
                <div className={`space-y-1 text-sm ${styles.accent}`}>
                  <p><strong>Invoice #:</strong> {invoice.invoice_number}</p>
                  <p><strong>Date:</strong> {formatDateSync(invoice.issue_date || invoice.created_at)}</p>
                  <p><strong>Due Date:</strong> {invoice.due_date ? formatDateSync(invoice.due_date) : 'N/A'}</p>
                  <p><strong>Status:</strong>
                    <span className={`ml-2 px-2 py-1 rounded-full text-xs font-medium ${getStatusColor(invoice.status || 'draft')}`}>
                      {invoice.status ? invoice.status.charAt(0).toUpperCase() + invoice.status.slice(1) : 'Draft'}
                    </span>
                  </p>
                </div>
              </div>
            </div>
          </div>

          {/* Client Information */}
          <div className="mb-8">
            <h4 className={`font-semibold mb-3 text-lg ${styles.contentText}`}>Bill To:</h4>
            <div className={`p-4 rounded-lg ${styles.clientSection}`}>
              <p className={`font-medium text-lg ${styles.clientText}`}>{invoice.client_name}</p>
              {invoice.client_email && <p className={styles.clientText}>{invoice.client_email}</p>}
              {invoice.client_phone && <p className={styles.clientText}>{invoice.client_phone}</p>}
              {invoice.client_address && cleanClientAddress(invoice.client_address) && (
                <div className="mt-2">
                  <p className={styles.clientText}>{cleanClientAddress(invoice.client_address)}</p>
                </div>
              )}
            </div>
          </div>

          {/* Line Items */}
          <div className="mb-8">
            <table className={`w-full rounded-lg overflow-hidden ${styles.tableBorder} border`}>
              <thead>
                <tr className={styles.tableHeader}>
                  <th className={`text-left py-4 px-4 font-semibold ${styles.tableText}`}>Description</th>
                  <th className={`text-center py-4 px-4 font-semibold w-20 ${styles.tableText}`}>Qty</th>
                  <th className={`text-right py-4 px-4 font-semibold w-24 ${styles.tableText}`}>Rate</th>
                  <th className={`text-right py-4 px-4 font-semibold w-24 ${styles.tableText}`}>Amount</th>
                </tr>
              </thead>
              <tbody>
                {lineItems.length > 0 ? lineItems.map((item, index) => (
                  <tr key={index} className={`${styles.tableBorder} border-b last:border-b-0 hover:bg-muted/10`}>
                    <td className={`py-4 px-4 ${styles.tableText}`}>{item.description}</td>
                    <td className={`py-4 px-4 text-center ${styles.tableText}`}>{item.quantity}</td>
                    <td className={`py-4 px-4 text-right ${styles.tableText}`}>
                      <FormattedCurrency amount={item.unit_price} />
                    </td>
                    <td className={`py-4 px-4 text-right font-medium ${styles.tableText}`}>
                      <FormattedCurrency amount={item.total} />
                    </td>
                  </tr>
                )) : (
                  <tr>
                    <td colSpan={4} className={`py-8 text-center ${styles.tableText} opacity-60`}>No line items available</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Totals */}
          <div className="flex justify-end mb-8">
            <div className="w-64">
              <div className={`p-4 space-y-3 ${styles.totalSection}`}>
                <div className={`flex justify-between ${styles.contentText}`}>
                  <span>Subtotal:</span>
                  <span><FormattedCurrency amount={subtotal} /></span>
                </div>
                {taxAmount > 0 && (
                  <div className={`flex justify-between ${styles.contentText}`}>
                    <span>Tax:</span>
                    <span><FormattedCurrency amount={taxAmount} /></span>
                  </div>
                )}
                {shippingAmount > 0 && (
                  <div className={`flex justify-between ${styles.contentText}`}>
                    <span>Shipping:</span>
                    <span><FormattedCurrency amount={shippingAmount} /></span>
                  </div>
                )}
                <div className={`border-t ${styles.tableBorder} pt-3 flex justify-between font-bold text-lg ${styles.contentText}`}>
                  <span>Total:</span>
                  <span><FormattedCurrency amount={getInvoiceTotal(invoice)} /></span>
                </div>
              </div>
            </div>
          </div>

          {/* Thank You Message */}
          <div className={`border-t ${styles.tableBorder} pt-6`}>
            <h4 className={`font-semibold mb-2 ${styles.contentText}`}>Thank You Message:</h4>
            <p className={`text-sm ${styles.contentText} opacity-80`}>
              {invoice.notes || 'Thank you for your business!'}
            </p>
          </div>
        </div>
      ) : null}
    </Modal>
  );
};
