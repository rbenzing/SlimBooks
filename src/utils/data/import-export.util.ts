import {
  type ClientImportData,
  type ExpenseImportData,
  type PaymentImportData,
  type ImportRowResult,
  type CSVRecord,
  type TaxTransaction
} from '@/types';
import { type PaymentMethod, type PaymentStatus } from '@/types';
import { validateClientData, validateExpenseData, validatePaymentData } from './validation.util';

export const exportToCSV = (data: CSVRecord[], filename: string) => {
  if (data.length === 0) return;

  const headers = Object.keys(data[0]);
  const csvContent = [
    headers.join(','),
    ...data.map(row =>
      headers.map(header => {
        const value = row[header];
        if (typeof value === 'string' && /[",\r\n]/.test(value)) {
          return `"${value.replace(/"/g, '""')}"`;
        }
        return value || '';
      }).join(',')
    )
  ].join('\n');

  // Without the mark a spreadsheet reads UTF-8 as the system code page.
  const blob = new Blob(['\uFEFF', csvContent], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  const url = URL.createObjectURL(blob);
  link.setAttribute('href', url);
  link.setAttribute('download', filename);
  link.style.visibility = 'hidden';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
};

// A spreadsheet runs a cell that starts like this, so typed text is marked as text.
/** A yes/no column, as this app or a spreadsheet writes it. */
export const isYes = (value: string | undefined): boolean => /^(yes|true|1)$/i.test(value ?? '');

export const asText = (value: string): string => /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;

/** The tax report's transactions as CSV rows. `Counted` adds up to the report's totals. */
export const taxTransactionRows = (transactions: TaxTransaction[]): CSVRecord[] =>
  transactions.map(t => ({
    Date: t.date,
    Type: t.kind,
    Party: asText(t.party),
    Category: asText(t.category),
    'Schedule C line': t.line ?? '',
    Description: asText(t.description),
    Reference: asText(t.reference),
    Amount: t.amount.toFixed(2),
    Counted: t.counted.toFixed(2),
    'Sales tax': t.salesTax.toFixed(2),
    Status: t.status,
    Receipts: String(t.receipts),
    'Receipt files': asText(t.receipt_files.join('; ')),
    'Payment method': t.payment_method
  }));

// The mark `asText` puts before a value, so that it reads back as it was.
const unmarked = (value: string): string => value.replace(/^'(?=[=+\-@\t\r])/, '');

// A value is quoted only when its closing quote ends it. Any other quote, as in
// 12" pipe, is a character: reading on to a partner would swallow the rows between.
const QUOTED = /[ \t]*"([^"]*(?:""[^"]*)*)"[ \t\r]*(?=,|\n|$)/y;
const BARE = /[^,\n]*/y;

/** The records of a file. A quoted value may hold commas and line breaks. */
const parseRecords = (text: string): string[][] => {
  const records: string[][] = [];
  let record: string[] = [];
  let at = 0;

  for (;;) {
    QUOTED.lastIndex = at;
    let value = QUOTED.exec(text)?.[1]?.replace(/""/g, '"');
    if (value !== undefined) {
      at = QUOTED.lastIndex;
    } else {
      BARE.lastIndex = at;
      value = BARE.exec(text)![0];
      at = BARE.lastIndex;
    }
    record.push(unmarked(value.trim()));

    if (text[at] !== ',') {
      records.push(record);
      record = [];
      if (at >= text.length) return records;
    }
    at++;
  }
};

export const parseCSV = (csvText: string): CSVRecord[] => {
  const [headers, ...records] = parseRecords(csvText.trim());
  if (records.length === 0) return [];

  return records.map(values => {
    const row: CSVRecord = {};
    headers!.forEach((header, index) => {
      row[header] = values[index] || '';
    });
    return row;
  });
};

export const parseClientCSV = (csvText: string): ClientImportData[] => {
  const records = parseCSV(csvText);
  return records.map(record => ({
    name: record.name || record.Name || '',
    email: record.email || record.Email || '',
    phone: record.phone || record.Phone || '',
    company: record.company || record.Company || '',
    address: record.address || record.Address || '',
    city: record.city || record.City || '',
    state: record.state || record.State || '',
    zipCode: record.zipCode || record['Zip Code'] || record.zip || '',
    country: record.country || record.Country || ''
  }));
};

export const parseExpenseCSV = (csvText: string): ExpenseImportData[] => {
  const records = parseCSV(csvText);
  return records.map(record => ({
    description: record.description || record.Description || '',
    amount: parseFloat(record.amount || record.Amount || '0'),
    category: record.category || record.Category || '',
    date: record.date || record.Date || '',
    // `merchant`/`Merchant` are tolerated legacy CSV headers from user files;
    // they are normalised onto the single internal `vendor` field.
    vendor: record.vendor || record.Vendor || record.merchant || record.Merchant || '',
    receipt_number: record.receipt_number || record['Receipt Number'] || '',
    notes: record.notes || record.Notes || ''
  }));
};

export const parsePaymentCSV = (csvText: string): PaymentImportData[] => {
  const records = parseCSV(csvText);
  return records.map(record => ({
    client_name: record.client_name || record['Client Name'] || '',
    amount: parseFloat(record.amount || record.Amount || '0'),
    method: (record.method || record.Method || 'cash') as PaymentMethod,
    date: record.date || record.Date || '',
    // 'received' is the only sensible default: a payment being imported has
    // already been taken. 'completed' is not a PaymentStatus at all, so rows
    // without a status column were rejected by the API one at a time.
    status: (record.status || record.Status || 'received') as PaymentStatus,
    reference_number: record.reference_number || record['Reference Number'] || '',
    notes: record.notes || record.Notes || ''
  }));
};

export { validateClientData, validateExpenseData, validatePaymentData };

export const validateClientImportData = (data: ClientImportData[]): ImportRowResult<ClientImportData>[] => {
  return data.map((client, index) => {
    const validation = validateClientData(client);
    return {
      index,
      data: client,
      isValid: validation.isValid,
      errors: validation.errors,
      warnings: validation.warnings
    };
  });
};

export const validateExpenseImportData = (data: ExpenseImportData[]): ImportRowResult<ExpenseImportData>[] => {
  return data.map((expense, index) => {
    const validation = validateExpenseData(expense);
    return {
      index,
      data: expense,
      isValid: validation.isValid,
      errors: validation.errors,
      warnings: validation.warnings
    };
  });
};

export const validatePaymentImportData = (data: PaymentImportData[]): ImportRowResult<PaymentImportData>[] => {
  return data.map((payment, index) => {
    const validation = validatePaymentData(payment);
    return {
      index,
      data: payment,
      isValid: validation.isValid,
      errors: validation.errors,
      warnings: validation.warnings
    };
  });
};