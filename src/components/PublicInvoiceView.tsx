import React, { useState, useEffect } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { Download, AlertTriangle } from 'lucide-react';
import { CompanyHeader } from './invoices/CompanyHeader';
import { formatDateSync } from '@/components/ui/FormattedDate';
import { FormattedCurrency } from '@/components/ui/FormattedCurrency';
import { pdfService } from '@/services/pdf.svc';
import { API_BASE } from '@/utils/api';
import { useRuntimeConfig } from '@/hooks/useRuntimeConfig.hook';
import { type InvoiceItem, type PublicInvoiceData } from '@/types';
import { applyDateTimeSettings, formatClientAddress } from '@/utils/formatting';
import { getTemplateStyles } from '@/utils/business/invoiceTemplate.util';

export const PublicInvoiceView: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token');
  
  const [invoice, setInvoice] = useState<PublicInvoiceData | null>(null);
  const [lineItems, setLineItems] = useState<InvoiceItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [companyLogo, setCompanyLogo] = useState<string>('');
  const [isGeneratingPDF, setIsGeneratingPDF] = useState(false);
  const { data: runtimeConfig } = useRuntimeConfig();
  const pdfEnabled = runtimeConfig?.features.pdf === true;

  useEffect(() => {
    const loadInvoice = async () => {
      if (!id || !token) {
        setError('Invalid invoice link');
        setLoading(false);
        return;
      }

      try {
        // Use the new secure public endpoint
        const response = await fetch(`${API_BASE}/invoices/public/${id}?token=${token}`);

        if (!response.ok) {
          setError('Invalid or expired invoice link');
          setLoading(false);
          return;
        }

        const result = await response.json();
        if (!result.success || !result.data) {
          setError('Invoice not found');
          setLoading(false);
          return;
        }

        const invoiceRecord = result.data;

        // The visitor has no settings of their own: dates read as the sender wrote them.
        if (invoiceRecord.dateTimeSettings) {
          applyDateTimeSettings(invoiceRecord.dateTimeSettings);
        }

        setInvoice(invoiceRecord);

        // Set company logo from the included settings
        if (invoiceRecord.companySettings?.brandingImage) {
          setCompanyLogo(invoiceRecord.companySettings.brandingImage);
        }

        // A placeholder line stands for the goods alone: tax and shipping are
        // listed, and added, below it.
        const fallbackAmount = invoiceRecord.total_amount
          ? invoiceRecord.total_amount - (invoiceRecord.tax_amount || 0) - (invoiceRecord.shipping_amount || 0)
          : invoiceRecord.amount || 0;

        // Parse line items
        if (invoiceRecord.line_items) {
          try {
            const parsedLineItems = JSON.parse(invoiceRecord.line_items);
            if (parsedLineItems.length > 0) {
              setLineItems(parsedLineItems);
            } else {
              setLineItems([
                { id: 1, description: invoiceRecord.description || '', quantity: 1, unit_price: fallbackAmount, total: fallbackAmount }
              ]);
            }
          } catch {
            setLineItems([
              { id: 1, description: invoiceRecord.description || '', quantity: 1, unit_price: fallbackAmount, total: fallbackAmount }
            ]);
          }
        } else {
          // Fallback: create line item from invoice amount if no line_items data
          setLineItems([
            { id: 1, description: invoiceRecord.description || 'Invoice', quantity: 1, unit_price: fallbackAmount, total: fallbackAmount }
          ]);
        }

      } catch (error) {
        console.error('Error loading invoice:', error);
        setError('Failed to load invoice');
      } finally {
        setLoading(false);
      }
    };

    loadInvoice();
  }, [id, token]);

  const subtotal = lineItems.reduce((sum, item) => sum + item.total, 0);
  const taxAmount = invoice?.tax_amount || 0;
  const shippingAmount = invoice?.shipping_amount || 0;

  // Use calculated total, but fallback to invoice.total_amount if line items are empty
  const calculatedTotal = subtotal + taxAmount + shippingAmount;
  const total = calculatedTotal > 0 ? calculatedTotal : (invoice?.total_amount || invoice?.amount || 0);

  const handleDownloadPDF = async () => {
    if (!id || !token || !invoice) return;

    setIsGeneratingPDF(true);
    try {
      await pdfService.downloadPublicInvoicePDF(
        parseInt(id),
        token,
        invoice.invoice_number
      );
    } catch (error) {
      console.error('Error downloading PDF:', error);
      alert('Failed to generate PDF. Please try again.');
    } finally {
      setIsGeneratingPDF(false);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary mx-auto mb-4"></div>
          <p className="text-muted-foreground">Loading invoice...</p>
        </div>
      </div>
    );
  }

  if (error) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center max-w-md mx-auto p-6">
          <AlertTriangle className="h-16 w-16 text-destructive mx-auto mb-4" />
          <h1 className="text-2xl font-bold text-card-foreground mb-2">Unable to Load Invoice</h1>
          <p className="text-muted-foreground mb-4">{error}</p>
          <p className="text-sm text-muted-foreground">
            If you believe this is an error, please contact the sender for a new link.
          </p>
        </div>
      </div>
    );
  }

  if (!invoice) {
    return null;
  }

  const styles = getTemplateStyles(invoice.invoiceTemplate);

  return (
    <div className="min-h-screen bg-background">
      {/* Header with actions */}
      <div className="bg-card border-b border-border px-6 py-4">
        <div className="max-w-4xl mx-auto flex items-center justify-between">
          <div>
            <h1 className="text-xl font-semibold text-card-foreground">Invoice {invoice.invoice_number}</h1>
            <p className="text-sm text-muted-foreground">
              From {invoice.companySettings?.companyName}
            </p>
          </div>
          <div className="flex space-x-3">
            {pdfEnabled && (
              <button
                onClick={handleDownloadPDF}
                disabled={isGeneratingPDF}
                className="flex items-center px-4 py-2 bg-secondary text-secondary-foreground rounded-lg hover:bg-secondary/80 transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                <Download className="h-4 w-4 mr-2" />
                {isGeneratingPDF ? 'Generating PDF...' : 'Download PDF'}
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Invoice Content */}
      <div className="max-w-4xl mx-auto p-6">
        <div className="bg-card rounded-lg shadow-lg p-8 border">
          {/* Company Header */}
          <div className={`flex justify-between items-start p-6 mb-8 ${styles.invoiceHeader}`}>
            <div className="rounded-lg bg-card p-3">
              <CompanyHeader companyLogo={companyLogo} companySettings={invoice.companySettings} />
            </div>
            <div className="text-right">
              <h2 className={`text-3xl font-bold mb-2 ${styles.title}`}>INVOICE</h2>
              <div className="space-y-1">
                <div>
                  <span className={`text-sm ${styles.accent}`}>Invoice # </span>
                  <span className={`font-medium ${styles.title}`}>{invoice.invoice_number}</span>
                </div>
                <div>
                  <span className={`text-sm ${styles.accent}`}>Issue Date: </span>
                  <span className={`font-medium ${styles.title}`}>{formatDateSync(invoice.issue_date)}</span>
                </div>
                <div>
                  <span className={`text-sm ${styles.accent}`}>Due Date: </span>
                  <span className={`font-medium ${styles.title}`}>{formatDateSync(invoice.due_date)}</span>
                </div>
                <div>
                  <span className={`text-sm ${styles.accent}`}>Status: </span>
                  <span className={`inline-flex px-2 py-1 rounded-full text-xs font-medium ${
                    invoice.status === 'paid' ? 'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-200' :
                    invoice.status === 'sent' ? 'bg-blue-100 text-blue-800 dark:bg-blue-900 dark:text-blue-200' :
                    invoice.status === 'overdue' ? 'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-200' :
                    'bg-gray-100 text-gray-800 dark:bg-gray-900 dark:text-gray-200'
                  }`}>
                    {invoice.status.charAt(0).toUpperCase() + invoice.status.slice(1)}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Client Information */}
          <div className="mb-8">
            <h3 className="text-lg font-semibold text-card-foreground mb-2">Bill To:</h3>
            <div className="text-muted-foreground">
              <div className="font-medium text-card-foreground">{invoice.client_name}</div>
              {invoice.client_company && <div>{invoice.client_company}</div>}
              {invoice.client_email && <div>{invoice.client_email}</div>}
              {invoice.client_phone && <div>{invoice.client_phone}</div>}
              {(invoice.client_address || invoice.client_city || invoice.client_state || invoice.client_zip) && (
                <div className="whitespace-pre-line">
                  {formatClientAddress({
                    address: invoice.client_address,
                    city: invoice.client_city,
                    state: invoice.client_state,
                    zipCode: invoice.client_zip,
                    country: invoice.client_country
                  })}
                </div>
              )}
            </div>
          </div>

          {/* Line Items */}
          <div className="mb-8">
            <table className="w-full">
              <thead>
                <tr className={`border-b-2 ${styles.tableHeader}`}>
                  <th className="text-left py-3 font-semibold text-card-foreground">Description</th>
                  <th className="text-center py-3 font-semibold w-20 text-card-foreground">Qty</th>
                  <th className="text-right py-3 font-semibold w-24 text-card-foreground">Rate</th>
                  <th className="text-right py-3 font-semibold w-24 text-card-foreground">Amount</th>
                </tr>
              </thead>
              <tbody>
                {lineItems.map((item) => (
                  <tr key={item.id} className="border-b border-border">
                    <td className="py-3 text-card-foreground">{item.description}</td>
                    <td className="py-3 text-center text-muted-foreground">{item.quantity}</td>
                    <td className="py-3 text-right text-muted-foreground">
                      <FormattedCurrency customSettings={invoice.currencySettings} amount={item.unit_price} />
                    </td>
                    <td className="py-3 text-right font-medium text-card-foreground">
                      <FormattedCurrency customSettings={invoice.currencySettings} amount={item.total} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Totals */}
          <div className="flex justify-end mb-8">
            <div className="w-64 space-y-2">
              <div className="flex justify-between text-muted-foreground">
                <span>Subtotal:</span>
                <span><FormattedCurrency customSettings={invoice.currencySettings} amount={subtotal} /></span>
              </div>
              {taxAmount > 0 && (
                <div className="flex justify-between text-muted-foreground">
                  <span>Tax:</span>
                  <span><FormattedCurrency customSettings={invoice.currencySettings} amount={taxAmount} /></span>
                </div>
              )}
              {shippingAmount > 0 && (
                <div className="flex justify-between text-muted-foreground">
                  <span>Shipping:</span>
                  <span><FormattedCurrency customSettings={invoice.currencySettings} amount={shippingAmount} /></span>
                </div>
              )}
              <div className="flex justify-between text-lg font-bold text-card-foreground border-t border-border pt-2">
                <span>Total:</span>
                <span><FormattedCurrency customSettings={invoice.currencySettings} amount={total} /></span>
              </div>
            </div>
          </div>

          {/* Notes */}
          {invoice.notes && (
            <div className="border-t border-border pt-6">
              <h4 className="font-semibold text-card-foreground mb-2">Notes:</h4>
              <p className="text-muted-foreground whitespace-pre-line">{invoice.notes}</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
};

export { PublicInvoiceView as default };
