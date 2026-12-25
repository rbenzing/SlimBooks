// The invoice and reminder emails.
//
// Written here rather than in the browser: an endpoint that sent whatever it
// was given let any account write any message from the company's address.

import { invoiceService } from './InvoiceService.js';
import { settingsService } from './SettingsService.js';
import { databaseService } from '../core/DatabaseService.js';
import { NotFoundError, ValidationError } from '../middleware/errorHandler.js';
import { companyToday } from '../utils/companyDay.util.js';
import { validationConfig } from '../config/index.js';
import {
  escapeHtml, formatAddressLine, formatDay, formatMoney, type MoneyFormat
} from '../shared/documentFormat.util.js';

export type InvoiceEmailKind = 'invoice' | 'reminder';

export interface InvoiceEmail {
  to: string;
  subject: string;
  html: string;
  text: string;
}

interface Company {
  companyName?: string;
  email?: string;
  phone?: string;
  address?: string;
  city?: string;
  state?: string;
  zipCode?: string;
}

const DEFAULT_MONEY: MoneyFormat = {
  currency: 'USD', symbolPosition: 'before', decimalPlaces: 2, thousandsSeparator: ',', decimalSeparator: '.'
};

const stored = async <T>(key: string): Promise<Partial<T>> => {
  const value = await settingsService.getSettingByKey(key);
  return value && typeof value === 'object' ? value as Partial<T> : {};
};

/** A stored `yyyy-MM-dd` day, written without moving it through a time zone. */
const writtenDay = (day: string | null | undefined, format: string): string => {
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(day ?? '');
  return match ? formatDay(new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3])), format) : '';
};

// What forms accept. Bulk import does not check, and these two are the free
// text left in the message.
const MAX_INVOICE_NUMBER = 50;

const paragraph = (content: string): string => `<p style="color: #333; line-height: 1.6;">${content}</p>`;

export const composeInvoiceEmail = async (
  invoiceId: number,
  kind: InvoiceEmailKind,
  publicUrl: string
): Promise<InvoiceEmail> => {
  const invoice = await invoiceService.getInvoiceById(invoiceId);
  if (!invoice || invoice.deleted_at) throw new NotFoundError('Invoice');

  // The client's address as it is now, whatever the invoice was billed to.
  const client = await databaseService.getOne<{ email: string | null }>(
    'SELECT email FROM clients WHERE id = ? AND deleted_at IS NULL',
    [invoice.client_id]
  );
  if (!client?.email) throw new ValidationError('This invoice has no current client with an email address');

  const [company, money, dates, link, today] = await Promise.all([
    stored<Company>('company.company_settings'),
    stored<MoneyFormat>('general.currency_format_settings'),
    stored<{ dateFormat: string }>('general.date_time_settings'),
    invoiceService.generatePublicInvoiceToken(invoiceId, publicUrl),
    companyToday()
  ]);

  const reminder = kind === 'reminder';
  const overdue = !!invoice.due_date && invoice.due_date < today;
  const name = company.companyName || 'Slimbooks';
  const number = invoice.invoice_number.slice(0, MAX_INVOICE_NUMBER);
  const clientName = (invoice.client_name || '').slice(0, validationConfig.maxFieldLengths.name);
  const heading = reminder ? 'Payment Reminder' : 'New Invoice';
  const action = reminder ? 'View & Pay Invoice' : 'View Invoice';
  const facts: Array<[string, string]> = [
    ['Amount', formatMoney(invoice.total_amount || invoice.amount, { ...DEFAULT_MONEY, ...money })],
    ['Due Date', writtenDay(invoice.due_date, dates.dateFormat || 'MM/DD/YYYY')],
    reminder ? ['Status', overdue ? 'Overdue' : 'Due Soon'] : ['To', clientName]
  ];
  const message = reminder
    ? `This is a friendly reminder that invoice ${number} ${overdue ? 'is now overdue' : 'is due soon'}. ` +
      'Please review the invoice and submit your payment at your earliest convenience.'
    : "We've prepared a new invoice for you. Please review the details and submit your payment by the due date.";
  const contact = [company.email, company.phone, formatAddressLine(company)].filter(Boolean) as string[];
  const closing = `This email was sent by ${name}. If you have any questions about this invoice, please contact us.`;

  const html = [
    '<div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px;">',
    `<h1 style="color: #333; text-align: center;">${escapeHtml(name)}</h1>`,
    `<p style="color: ${reminder ? '#dc3545' : '#666'}; text-align: center;">${heading}</p>`,
    '<div style="background-color: #f8f9fa; padding: 20px; border-radius: 8px;">',
    `<h2 style="color: #333; margin-top: 0;">Invoice ${escapeHtml(number)}</h2>`,
    ...facts.map(([label, value]) => `<p style="color: #666;"><strong>${label}:</strong> ${escapeHtml(value)}</p>`),
    '</div>',
    paragraph(`Hello ${escapeHtml(clientName)},`),
    paragraph(escapeHtml(message)),
    '<p style="text-align: center; margin: 30px 0;">',
    `<a href="${escapeHtml(link.publicUrl)}" style="background-color: ${reminder ? '#dc3545' : '#007bff'}; ` +
      'color: white; padding: 12px 30px; text-decoration: none; border-radius: 5px; font-weight: bold;">' +
      `${escapeHtml(action)}</a>`,
    '</p>',
    '<hr style="border: none; border-top: 1px solid #eee;">',
    ...[name, ...contact].map(line => `<p style="color: #666; font-size: 14px;">${escapeHtml(line)}</p>`),
    `<p style="color: #999; font-size: 12px; text-align: center;">${escapeHtml(closing)}</p>`,
    '</div>'
  ].join('\n');

  const text = [
    name, heading, '',
    `Invoice ${number}`,
    ...facts.map(([label, value]) => `${label}: ${value}`), '',
    `Hello ${clientName},`, '',
    message, '',
    `${action}: ${link.publicUrl}`, '',
    name, ...contact, '',
    closing
  ].join('\n');

  const subject = reminder ? `Payment Reminder: Invoice ${number} - ${name}` : `Invoice ${number} from ${name}`;

  return { to: client.email, subject, html, text };
};
