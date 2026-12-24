import React, { useState, useCallback } from 'react';
import { Upload, Download, FileText, CheckCircle, AlertCircle } from 'lucide-react';
import Modal from '@/components/ui/modal.cpt';
import { exportToCSV, parseCSV, validatePaymentData, getDateRangeForPeriod } from '@/utils/data';
import { mapPaymentRow, toPaymentExportRow } from '@/utils/data/paymentImport.util';
import {
  type PaymentValidationResult,
  type FieldMapping,
  type ImportExportProps,
  type PreviewDataItem,
  type ImportOutcome,
  PAYMENT_FIELDS
} from '@/types';
import { toast } from 'sonner';
import { themeClasses, getIconColorClasses, getButtonClasses } from '@/utils/themeUtils.util';
import { parseDisplayDate } from '@/utils/formatting';
import { useFiscalSettings } from '@/hooks/useFiscalSettings.hook';
import { ImportResult } from '@/components/ui/ImportResult.cpt';
import { FormattedCurrency } from '@/components/ui/FormattedCurrency';
import { type Payment } from '@/types';
import { PAYMENT_METHODS, PAYMENT_STATUSES } from '@/types';
import { authenticatedFetch } from '@/utils/api';

/** The end of the local day named by a calendar-day string, for a custom range. */
const endOfCalendarDay = (day: string): Date => {
  const date = parseDisplayDate(day);
  date.setHours(23, 59, 59, 999);
  return date;
};

export const PaymentImportExport: React.FC<ImportExportProps> = ({
  onClose,
  onImportComplete,
  currentPeriod,
  currentCustomRange,
  onPeriodChange
}) => {
  const [mode, setMode] = useState<'select' | 'import' | 'export'>('select');
  const [csvData, setCsvData] = useState<Array<Record<string, string | number | boolean | null | undefined>>>([]);
  const [csvHeaders, setCsvHeaders] = useState<string[]>([]);
  const [fieldMappings, setFieldMappings] = useState<FieldMapping[]>([]);
  const [previewData, setPreviewData] = useState<PreviewDataItem[]>([]);
  const [validationResults, setValidationResults] = useState<PaymentValidationResult[]>([]);
  const [isProcessing, setIsProcessing] = useState(false);
  const [importOutcome, setImportOutcome] = useState<ImportOutcome | null>(null);
  const [hiddenCount, setHiddenCount] = useState(0);

  const { fiscalYearStartMonth } = useFiscalSettings();

  /** How many of the submitted rows fall outside the caller's current view. */
  const countHidden = (rows: Array<Record<string, string | number | boolean>>): number => {
    if (!currentPeriod) return 0;
    const range = currentPeriod === 'custom' && currentCustomRange
      ? currentCustomRange
      : getDateRangeForPeriod(currentPeriod, fiscalYearStartMonth, new Date());
    return rows.filter(row => {
      const date = typeof row.date === 'string' ? parseDisplayDate(row.date) : null;
      return !date || isNaN(date.getTime()) || date < range.start || date > range.end;
    }).length;
  };

  const handleExport = async () => {
    try {
      const response = await authenticatedFetch('/api/payments');
      const data = await response.json();
      
      if (!data.success || !data.data?.payments) {
        toast.error('Failed to fetch payments for export');
        return;
      }

      const payments: Payment[] = data.data.payments;
      
      if (payments.length === 0) {
        toast.error('No payments to export');
        return;
      }

      const exportData = payments.map(toPaymentExportRow);

      exportToCSV(exportData, `payments-${new Date().toISOString().split('T')[0]}.csv`);
      toast.success('Payments exported successfully');
      onClose();
    } catch (error) {
      toast.error('Failed to export payments');
      console.error('Export error:', error);
    }
  };

  const handleFileUpload = useCallback((event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    const reader = new FileReader();
    reader.onload = (e) => {
      try {
        const csvText = e.target?.result as string;
        const parsedData = parseCSV(csvText);
        
        if (parsedData.length === 0) {
          toast.error('CSV file is empty or invalid');
          return;
        }

        setCsvData(parsedData);
        setCsvHeaders(Object.keys(parsedData[0]));
        
        // Initialize field mappings
        const initialMappings = PAYMENT_FIELDS.map(field => ({
          csvField: '',
          dbField: field.key
        }));
        setFieldMappings(initialMappings);
        
        setMode('import');
      } catch (error) {
        toast.error('Failed to parse CSV file');
        console.error('CSV parsing error:', error);
      }
    };
    
    reader.readAsText(file);
  }, []);

  const updateFieldMapping = (dbField: string, csvField: string) => {
    setFieldMappings(prev => 
      prev.map(mapping => 
        mapping.dbField === dbField 
          ? { ...mapping, csvField }
          : mapping
      )
    );
  };

  /** A row as it would be sent, with everything that stops it being sent. */
  const readRow = (csvRow: (typeof csvData)[number]) => {
    const { row, errors } = mapPaymentRow(csvRow, fieldMappings);
    const problems = [...errors, ...validatePaymentData(row).errors];
    return { row, isValid: problems.length === 0, errors: problems };
  };

  const generatePreview = () => {
    const rows = csvData.slice(0, 5).map(readRow);

    setPreviewData(rows.map(({ row }) => row));
    setValidationResults(rows.map(({ isValid, errors }) => ({ isValid, errors })));
  };

  const handleImport = async () => {
    setIsProcessing(true);
    
    try {
      const validPayments: Array<Record<string, string | number | boolean>> = [];
      /** The line of the file each sent payment came from; line 1 is the header. */
      const lines: number[] = [];
      const skipped: string[] = [];

      csvData.forEach((csvRow, index) => {
        const { row, isValid, errors } = readRow(csvRow);
        if (isValid) {
          validPayments.push(row);
          lines.push(index + 2);
        } else {
          skipped.push(`Row ${index + 2}: ${errors.join(' ')}`);
        }
      });

      if (validPayments.length === 0) {
        setImportOutcome({ imported: 0, failed: skipped.length, errors: skipped, span: null });
        setIsProcessing(false);
        return;
      }

      // Use bulk import endpoint
      const response = await authenticatedFetch('/api/payments/bulk-import', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ payments: validPayments })
      });
      
      const result = await response.json();

      if (!result.data) {
        throw new Error(result.error || 'Import failed');
      }

      const outcome: ImportOutcome = result.data;
      // The server counts the payments it was sent; the user counts lines.
      const refused = outcome.errors.map(error =>
        error.replace(/^Payment (\d+):/, (text, sent: string) => `Row ${lines[Number(sent) - 1] ?? text}:`));
      setImportOutcome({ ...outcome, failed: outcome.failed + skipped.length, errors: [...skipped, ...refused] });
      setHiddenCount(countHidden(validPayments));
      onImportComplete();
    } catch (error) {
      toast.error('Failed to import payments');
      console.error('Import error:', error);
    }

    setIsProcessing(false);
  };

  const title = mode === 'select'
    ? 'Import/Export Payments'
    : mode === 'export'
      ? 'Export Payments'
      : (importOutcome ? 'Import Results' : 'Import Payments');

  return (
    <Modal open onClose={onClose} title={title} size={mode === 'import' ? '4xl' : 'md'}>
      {mode === 'select' && (
        <div className="space-y-4">
          <button
            onClick={() => setMode('export')}
            className="w-full flex items-center justify-center p-4 border-2 border-dashed border-border rounded-lg hover:border-primary hover:bg-accent transition-colors"
          >
            <Download className={`${themeClasses.iconMedium} ${getIconColorClasses('blue')} mr-3`} />
            <div className="text-left">
              <div className="font-medium text-foreground">Export Payments</div>
              <div className="text-sm text-muted-foreground">Download all payments as CSV</div>
            </div>
          </button>

          <button
            onClick={() => document.getElementById('payment-csv-upload')?.click()}
            className="w-full flex items-center justify-center p-4 border-2 border-dashed border-border rounded-lg hover:border-primary hover:bg-accent transition-colors"
          >
            <Upload className={`${themeClasses.iconMedium} ${getIconColorClasses('blue')} mr-3`} />
            <div className="text-left">
              <div className="font-medium text-foreground">Import Payments</div>
              <div className="text-sm text-muted-foreground">Upload CSV file to import</div>
            </div>
          </button>

          <input
            id="payment-csv-upload"
            type="file"
            accept=".csv"
            onChange={handleFileUpload}
            className="hidden"
          />
        </div>
      )}

      {mode === 'export' && (
        <div className="text-center py-6">
          <FileText className={`h-12 w-12 ${getIconColorClasses('blue')} mx-auto mb-4`} />
          <p className="text-muted-foreground mb-6">Export all payments to a CSV file for backup or analysis.</p>

          <div className="space-y-3">
            <button
              onClick={handleExport}
              className={getButtonClasses('primary')}
            >
              Download CSV
            </button>
            <button
              onClick={() => setMode('select')}
              className={getButtonClasses('secondary')}
            >
              Back
            </button>
          </div>
        </div>
      )}

      {mode === 'import' && (
        importOutcome ? (
          <ImportResult
            outcome={importOutcome}
            hiddenCount={hiddenCount}
            onShowImported={(earliest, latest) => {
              onPeriodChange?.('custom', { start: parseDisplayDate(earliest), end: endOfCalendarDay(latest) });
              onClose();
            }}
            onDone={onClose}
          />
        ) : (
        <div className="space-y-6">
          {/* Field Mapping */}
          <div>
            <h3 className="text-lg font-medium text-foreground mb-4">Map CSV Fields</h3>
            <div className="mb-4 p-3 bg-muted rounded-lg">
              <p className="text-sm text-muted-foreground">
                <strong>Payment Method:</strong> Valid methods are: {PAYMENT_METHODS.join(', ')}. Common variations will be automatically mapped.
                <br />
                <strong>Status:</strong> Valid statuses are: {PAYMENT_STATUSES.join(', ')}. A status that is missing or not recognised is imported as "pending".
                <br />
                <strong>Amount:</strong> Currency symbols will be removed. A negative amount is only accepted on a refunded row.
              </p>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {PAYMENT_FIELDS.map(field => (
                <div key={field.key} className="flex items-center space-x-3">
                  <div className="w-32">
                    <label className="text-sm font-medium text-foreground">
                      {field.label}
                      {field.required && <span className="text-destructive">*</span>}
                    </label>
                  </div>
                  <select
                    value={fieldMappings.find(m => m.dbField === field.key)?.csvField || ''}
                    onChange={(e) => updateFieldMapping(field.key, e.target.value)}
                    className={themeClasses.select}
                  >
                    <option value="">Select CSV Column</option>
                    {csvHeaders.map(header => (
                      <option key={header} value={header}>{header}</option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
            <button
              onClick={generatePreview}
              className={`${getButtonClasses('primary')} mt-4`}
            >
              Generate Preview
            </button>
          </div>

          {/* Preview */}
          {previewData.length > 0 && (
            <div>
              <h3 className="text-lg font-medium text-foreground mb-4">Preview (First 5 Records)</h3>
              <div className="overflow-x-auto">
                <table className={themeClasses.table}>
                  <thead className="bg-muted">
                    <tr>
                      <th className="px-4 py-2 text-left text-sm font-medium text-foreground">Status</th>
                      {PAYMENT_FIELDS.map(field => (
                        <th key={field.key} className="px-4 py-2 text-left text-sm font-medium text-foreground">
                          {field.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {previewData.map((row, index) => (
                      <tr key={index} className="border-t border-border">
                        <td className="px-4 py-2">
                          {validationResults[index]?.isValid ? (
                            <CheckCircle className={`${themeClasses.iconSmall} ${getIconColorClasses('green')}`} />
                          ) : (
                            <AlertCircle className={`${themeClasses.iconSmall} ${getIconColorClasses('red')}`} />
                          )}
                        </td>
                        {PAYMENT_FIELDS.map(field => (
                          <td key={field.key} className="px-4 py-2 text-sm text-foreground">
                            {field.key === 'amount' ? <FormattedCurrency amount={Number(row[field.key]) || 0} /> : (row[field.key] || '-')}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Actions */}
          <div className="flex justify-between">
            <button
              onClick={() => setMode('select')}
              className={getButtonClasses('secondary')}
            >
              Back
            </button>
            <div className="space-x-3">
              <button
                onClick={handleImport}
                disabled={isProcessing || previewData.length === 0}
                className={`${getButtonClasses('primary')} disabled:opacity-50 disabled:cursor-not-allowed`}
              >
                {isProcessing ? 'Importing...' : 'Import Payments'}
              </button>
            </div>
          </div>
        </div>
        )
      )}
    </Modal>
  );
};