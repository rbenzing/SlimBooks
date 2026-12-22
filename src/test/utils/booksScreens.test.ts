/**
 * The screens total their own figures, so they need the server's rules too.
 */
import { describe, it, expect } from 'vitest';
import {
  getInvoiceStatusPermissions,
  invoiceRevenue,
  isBillableInvoice,
  keepSavedRates
} from '@/utils/business/invoice.util';
import type { InvoiceStatus, ShippingRate, TaxRate } from '@/types';

const tax: TaxRate[] = [{ id: 't1', name: 'Sales tax', rate: 10, isDefault: true }];
const shipping: ShippingRate[] = [{ id: 's1', name: 'Post', amount: 15, isDefault: true }];

describe('invoice rules on screen', () => {
  it.each([
    ['draft', false], ['cancelled', false], ['sent', true], ['overdue', true], ['paid', true]
  ] as const)('counts a %s invoice as a sale: %s', (status, expected) => {
    expect(isBillableInvoice({ status })).toBe(expected);
  });

  it.each([
    ['draft', true], ['sent', false], ['overdue', false], ['paid', false], ['cancelled', false]
  ] as const)('offers delete for a %s invoice: %s', (status, expected) => {
    expect(getInvoiceStatusPermissions(status as InvoiceStatus).canDelete).toBe(expected);
  });
});

describe('revenue on screen', () => {
  it('is the invoice total less its sales tax, as the reports count it', () => {
    expect(invoiceRevenue({ amount: 100, tax_amount: 10, total_amount: 125 })).toBe(115);
    expect(invoiceRevenue({ amount: 100, tax_amount: 0, total_amount: 0 })).toBe(100);
  });
});

describe('editing an invoice keeps the rates it was issued with', () => {
  it('uses the saved percentage and shipping, not the current settings', () => {
    const rates = keepSavedRates(
      { amount: 200, tax_amount: 16, tax_rate_id: 't1', shipping_amount: 9, shipping_rate_id: 's1' },
      tax, shipping
    );

    expect(rates.selectedTax).toMatchObject({ id: 't1', rate: 8 });
    expect(rates.selectedShipping).toMatchObject({ id: 's1', amount: 9 });
    expect(rates.taxRates.filter(rate => rate.id === 't1')).toEqual([rates.selectedTax]);
  });

  it('keeps charges whose rate has since been removed from the settings', () => {
    const rates = keepSavedRates(
      { amount: 100, tax_amount: 7, tax_rate_id: 'gone', shipping_amount: 4 },
      tax, shipping
    );

    expect(rates.selectedTax!.rate).toBeCloseTo(7);
    expect(rates.selectedShipping!.amount).toBe(4);
  });

  it('adds no tax or shipping to an invoice that had none', () => {
    const rates = keepSavedRates({ amount: 100, tax_amount: 0, shipping_amount: 0 }, tax, shipping);

    expect(rates.selectedTax).toBeNull();
    expect(rates.selectedShipping).toBeNull();
  });
});
