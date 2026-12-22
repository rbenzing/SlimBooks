import { type Invoice, type InvoiceItem, type InvoiceStatus, type ShippingRate, type TaxRate } from '@/types';

export interface InvoiceStatusPermissions {
  canEdit: boolean;
  canSave: boolean;
  canSend: boolean;
  canDelete: boolean;
  showDeleteOnly: boolean;
}

export const getInvoiceStatusPermissions = (
  status: InvoiceStatus | undefined,
  _dueDate?: string
): InvoiceStatusPermissions => {
  switch (status) {
    case 'paid':
      return {
        canEdit: false,
        canSave: false,
        canSend: false,
        canDelete: false,
        showDeleteOnly: false
      };

    case 'sent':
      return {
        canEdit: true,
        canSave: true,
        canSend: false,
        canDelete: false,
        showDeleteOnly: false
      };

    case 'overdue':
      return {
        canEdit: true,
        canSave: true,
        canSend: true,
        canDelete: false,
        showDeleteOnly: false
      };

    case 'cancelled':
      return {
        canEdit: true,
        canSave: true,
        canSend: false,
        canDelete: false,
        showDeleteOnly: false
      };

    case 'draft':
    default:
      return {
        canEdit: true,
        canSave: true,
        canSend: true,
        canDelete: true,
        showDeleteOnly: false
      };
  }
};

export const getInvoiceStatusColor = (status: InvoiceStatus): string => {
  switch (status) {
    case 'draft':
      return 'gray';
    case 'sent':
      return 'blue';
    case 'paid':
      return 'green';
    case 'overdue':
      return 'red';
    default:
      return 'gray';
  }
};

/** A stored line item, before it has been normalised into an InvoiceItem. */
interface RawLineItem {
  id?: number;
  description?: string;
  desc?: string;
  quantity?: number | string;
  qty?: number | string;
  unit_price?: number | string;
  price?: number | string;
  rate?: number | string;
  unitPrice?: number | string;
  amount?: number | string;
  total?: number | string;
  lineTotal?: number | string;
}

export function parseLineItems(raw: unknown): InvoiceItem[] {
  if (!raw) return [];
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    if (!Array.isArray(parsed)) return [];

    return (parsed as RawLineItem[])
      .map((item, index) => {
        const quantity = parseFloat(String(item.quantity ?? item.qty ?? 1));
        const unit_price = parseFloat(String(item.unit_price ?? item.price ?? item.rate ?? item.unitPrice ?? 0));
        const amount = parseFloat(String(item.amount ?? item.total ?? item.lineTotal ?? 0));
        const calculated = quantity * unit_price;
        const finalTotal = amount > 0 ? amount : calculated;

        return {
          id: item.id ?? index + 1,
          description: item.description ?? item.desc ?? '',
          quantity: isNaN(quantity) ? 1 : quantity,
          unit_price: isNaN(unit_price) ? 0 : unit_price,
          total: isNaN(finalTotal) ? 0 : finalTotal,
        } as InvoiceItem;
      })
      .filter(
        (item) =>
          item.description.trim() !== '' || item.unit_price > 0 || item.total > 0
      );
  } catch {
    return [];
  }
}

/**
 * What the client owes. `amount` is the subtotal; the fallback covers rows
 * written before `total_amount` was filled in.
 */
export const getInvoiceTotal = (invoice: Pick<Invoice, 'amount' | 'total_amount'>): number =>
  invoice.total_amount || invoice.amount || 0;

/** What an invoice earns: its total less the sales tax, as the server's reports count it. */
export const invoiceRevenue = (invoice: Pick<Invoice, 'amount' | 'tax_amount' | 'total_amount'>): number =>
  invoice.total_amount ? invoice.total_amount - (invoice.tax_amount || 0) : invoice.amount || 0;

/** A draft or a cancelled invoice is not a sale, so no total counts it. */
export const isBillableInvoice = (invoice: Pick<Invoice, 'status'>): boolean =>
  invoice.status === 'sent' || invoice.status === 'overdue' || invoice.status === 'paid';

/**
 * The rate choices for editing a saved invoice.
 *
 * The invoice keeps what it was charged: the matching choice carries the saved
 * percentage and amount, so a later change in the settings does not reprice it.
 */
export const keepSavedRates = (
  invoice: Pick<Invoice, 'amount' | 'tax_amount' | 'tax_rate_id' | 'shipping_amount' | 'shipping_rate_id'>,
  taxRates: TaxRate[],
  shippingRates: ShippingRate[]
): {
  taxRates: TaxRate[];
  selectedTax: TaxRate | null;
  shippingRates: ShippingRate[];
  selectedShipping: ShippingRate | null;
} => {
  const keep = <T extends { id: string }>(rates: T[], saved: T): T[] =>
    rates.some(rate => rate.id === saved.id)
      ? rates.map(rate => (rate.id === saved.id ? saved : rate))
      : [...rates, saved];

  let selectedTax: TaxRate | null = null;
  if (invoice.tax_amount > 0 && invoice.amount > 0) {
    const current = taxRates.find(rate => rate.id === invoice.tax_rate_id);
    selectedTax = {
      id: invoice.tax_rate_id || 'saved-tax',
      name: current?.name ?? 'Saved tax',
      rate: Number(((invoice.tax_amount / invoice.amount) * 100).toFixed(8)),
      isDefault: false
    };
  }

  let selectedShipping: ShippingRate | null = null;
  if (invoice.shipping_amount > 0) {
    const current = shippingRates.find(rate => rate.id === invoice.shipping_rate_id);
    selectedShipping = {
      id: invoice.shipping_rate_id || 'saved-shipping',
      name: current?.name ?? 'Saved shipping',
      amount: invoice.shipping_amount,
      isDefault: false
    };
  }

  return {
    taxRates: selectedTax ? keep(taxRates, selectedTax) : taxRates,
    selectedTax,
    shippingRates: selectedShipping ? keep(shippingRates, selectedShipping) : shippingRates,
    selectedShipping
  };
};

export const generateInvoiceNumberPattern = (
  prefix: string = 'INV',
  year: number = new Date().getFullYear(),
  sequence: number = 1,
  paddingLength: number = 4
): string => {
  const paddedSequence = sequence.toString().padStart(paddingLength, '0');
  return `${prefix}-${year}-${paddedSequence}`;
};

export const parseInvoiceNumber = (invoiceNumber: string): {
  prefix?: string;
  year?: number;
  sequence?: number;
} => {
  const pattern = /^([A-Za-z]+)-(\d{4})-(\d+)$/;
  const match = invoiceNumber.match(pattern);

  if (match) {
    return {
      prefix: match[1],
      year: parseInt(match[2], 10),
      sequence: parseInt(match[3], 10)
    };
  }

  return {};
};

export const getNextInvoiceNumber = (
  lastInvoiceNumber: string,
  prefix: string = 'INV'
): string => {
  const parsed = parseInvoiceNumber(lastInvoiceNumber);
  const currentYear = new Date().getFullYear();

  if (parsed.year === currentYear && parsed.sequence) {
    return generateInvoiceNumberPattern(prefix, currentYear, parsed.sequence + 1);
  }

  return generateInvoiceNumberPattern(prefix, currentYear, 1);
};

/**
 * The invoice money maths, in one place.
 *
 * This existed, was tested, and had no caller: the create page, the recurring
 * create page and the edit page (twice) each carried their own copy of the same
 * four lines. Four copies of a money calculation drift silently, and two of them
 * already spelled the tax step differently — `subtotal * (rate / 100)` against
 * `(subtotal * rate) / 100`, which are not bit-identical in floating point.
 *
 * `total` on a line item is honoured when present, because that is what the
 * editors bind to and what a saved invoice carries; it falls back to
 * quantity × unit_price, which is how the editors derive it in the first place.
 * Tax applies to the subtotal only — shipping is added after, never taxed.
 */
export const calculateInvoiceTotal = (
  lineItems: Array<{ quantity: number; unit_price: number; total?: number }>,
  taxRate: number = 0,
  shippingAmount: number = 0
): {
  subtotal: number;
  taxAmount: number;
  total: number;
} => {
  const subtotal = lineItems.reduce(
    (sum, item) => sum + (item.total ?? item.quantity * item.unit_price),
    0
  );
  const taxAmount = subtotal * (taxRate / 100);
  const total = subtotal + taxAmount + shippingAmount;

  return {
    subtotal,
    taxAmount,
    total
  };
};