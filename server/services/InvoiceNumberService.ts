// Invoice Number Generation Service
// Centralized service for generating unique invoice numbers

import { databaseService } from '../core/DatabaseService.js';
import { companyToday } from '../utils/companyDay.util.js';

/**
 * Service for generating unique invoice numbers
 * Uses database counter and settings for consistent numbering
 */
export class InvoiceNumberService {
  private static instance: InvoiceNumberService;

  static getInstance(): InvoiceNumberService {
    if (!InvoiceNumberService.instance) {
      InvoiceNumberService.instance = new InvoiceNumberService();
    }
    return InvoiceNumberService.instance;
  }

  /**
   * Generate a unique invoice number based on settings
   * @returns Promise<string> - Generated invoice number
   */
  async generateInvoiceNumber(): Promise<string> {
    try {
      // Get user's invoice numbering settings
      const settings = await this.getInvoiceNumberSettings();

      const today = await companyToday();

      // Numbers typed by hand or imported can sit ahead of the counter. Issuing
      // one fails the insert, which rolls the counter back to issue it again.
      let invoiceNumber: string;
      do {
        const counter = await databaseService.getNextSequence('invoice_counter');
        invoiceNumber = this.formatInvoiceNumber(counter, settings.prefix, today);
      } while (await this.isTaken(invoiceNumber));

      return invoiceNumber;
    } catch (error) {
      console.error('Error generating invoice number:', error);
      throw new Error('Failed to generate invoice number', { cause: error });
    }
  }

  /**
   * Get invoice number settings from database
   */
  private async getInvoiceNumberSettings(): Promise<{ prefix: string }> {
    try {
      const settings = await databaseService.getOne<{ value: string }>(
        'SELECT value FROM settings WHERE `key` = ? AND category = ?',
        ['general.invoice_number_settings', 'general']
      );

      if (settings && settings.value) {
        const parsed = JSON.parse(settings.value);
        return { prefix: parsed.prefix || 'INV' };
      }
    } catch (error) {
      console.warn('Could not load invoice number settings, using defaults:', error);
    }

    // Return default settings
    return { prefix: 'INV' };
  }

  /**
   * Format invoice number according to pattern
   */
  private formatInvoiceNumber(counter: number, prefix: string, today: string): string {
    const [year, month] = today.split('-');
    const paddedCounter = String(counter).padStart(4, '0');

    // Format: PREFIX-YYYYMM-XXXX (e.g., INV-202412-0001)
    return `${prefix}-${year}${month}-${paddedCounter}`;
  }

  private async isTaken(invoiceNumber: string): Promise<boolean> {
    return !!await databaseService.getOne('SELECT id FROM invoices WHERE invoice_number = ?', [invoiceNumber]);
  }

  /**
   * Check if invoice number already exists
   */
  async isInvoiceNumberUnique(invoiceNumber: string): Promise<boolean> {
    try {
      const existing = await databaseService.getOne(
        'SELECT id FROM invoices WHERE invoice_number = ?',
        [invoiceNumber]
      );
      return !existing;
    } catch (error) {
      console.error('Error checking invoice number uniqueness:', error);
      return false;
    }
  }

  /**
   * Get next invoice number without incrementing counter (preview)
   */
  async getNextInvoiceNumber(): Promise<string> {
    try {
      const settings = await this.getInvoiceNumberSettings();
      const counter = await databaseService.getOne<{ value: number }>(
        'SELECT value FROM counters WHERE name = ?',
        ['invoice_counter']
      );

      let nextNumber = counter ? counter.value + 1 : 1;
      const today = await companyToday();
      let invoiceNumber = this.formatInvoiceNumber(nextNumber, settings.prefix, today);
      while (await this.isTaken(invoiceNumber)) {
        invoiceNumber = this.formatInvoiceNumber(++nextNumber, settings.prefix, today);
      }
      return invoiceNumber;
    } catch (error) {
      console.error('Error getting next invoice number:', error);
      throw new Error('Failed to get next invoice number', { cause: error });
    }
  }
}

export const invoiceNumberService = InvoiceNumberService.getInstance();