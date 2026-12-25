// How amounts, days and addresses are written on a document. Shared, so an
// emailed invoice reads the same as the one on screen.

export const CURRENCY_OPTIONS = [
  { value: 'USD', label: 'USD - US Dollar', symbol: '$' },
  { value: 'EUR', label: 'EUR - Euro', symbol: '€' },
  { value: 'GBP', label: 'GBP - British Pound', symbol: '£' },
  { value: 'CAD', label: 'CAD - Canadian Dollar', symbol: 'C$' },
  { value: 'AUD', label: 'AUD - Australian Dollar', symbol: 'A$' },
  { value: 'JPY', label: 'JPY - Japanese Yen', symbol: '¥' },
  { value: 'CHF', label: 'CHF - Swiss Franc', symbol: 'CHF' },
  { value: 'CNY', label: 'CNY - Chinese Yuan', symbol: '¥' },
  { value: 'INR', label: 'INR - Indian Rupee', symbol: '₹' },
  { value: 'BRL', label: 'BRL - Brazilian Real', symbol: 'R$' }
] as const;

export interface MoneyFormat {
  currency: string;
  symbolPosition: string;
  decimalPlaces: number;
  thousandsSeparator: string;
  decimalSeparator: string;
}

export const getCurrencySymbol = (currencyCode: string): string =>
  CURRENCY_OPTIONS.find(currency => currency.value === currencyCode)?.symbol ?? currencyCode;

const formatMagnitude = (amount: number, format: MoneyFormat): string => {
  const { decimalPlaces, thousandsSeparator, decimalSeparator } = format;
  const [whole = '', fraction] = Number(amount.toFixed(decimalPlaces)).toFixed(decimalPlaces).split('.');
  const grouped = thousandsSeparator === 'none'
    ? whole
    : whole.replace(/(\d)(?=(\d{3})+(?!\d))/g, `$1${thousandsSeparator}`);

  return decimalPlaces > 0 ? `${grouped}${decimalSeparator}${fraction}` : grouped;
};

/** Places the symbol and sign: `-$250.00`, not `$-250.00`, for credits and refunds. */
export const withSymbol = (
  magnitude: string,
  symbol: string,
  isNegative: boolean,
  symbolPosition: string
): string => {
  const sign = isNegative ? '-' : '';
  return symbolPosition === 'before' ? `${sign}${symbol}${magnitude}` : `${sign}${magnitude}${symbol}`;
};

export const formatMoney = (amount: number | undefined | null, format: MoneyFormat): string => {
  const safe = amount || 0;
  return withSymbol(
    formatMagnitude(Math.abs(safe), format), getCurrencySymbol(format.currency), safe < 0, format.symbolPosition
  );
};

/** A date's own local day in the chosen format. */
export const formatDay = (date: Date, format: string): string => {
  if (format === 'YYYY-MM-DD') {
    const month = String(date.getMonth() + 1).padStart(2, '0');
    return `${date.getFullYear()}-${month}-${String(date.getDate()).padStart(2, '0')}`;
  }
  const month = format.startsWith('MMMM') ? 'long' : format.includes('MMM') ? 'short' : '2-digit';
  return date.toLocaleDateString(format.startsWith('DD') ? 'en-GB' : 'en-US', {
    year: 'numeric', month, day: month === '2-digit' ? '2-digit' : 'numeric'
  });
};

export const formatAddressLine = (fields: {
  address?: string | null; city?: string | null; state?: string | null; zipCode?: string | null;
}): string =>
  [fields.address, fields.city, fields.state, fields.zipCode]
    .map(part => part?.trim())
    .filter(Boolean)
    .join(', ');

export const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);
