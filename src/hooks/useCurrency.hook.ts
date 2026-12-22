import { useEffect, useState } from 'react';
import {
  formatCurrencyWith,
  getCurrencySettings,
  getCurrencySymbol
} from '@/utils/formatting';
import { DEFAULT_CURRENCY_SETTINGS } from '@/lib/constants';

/**
 * The currency setting for places that need a plain string — option labels,
 * input prefixes — where <FormattedCurrency> cannot go.
 */
export const useCurrency = () => {
  const [settings, setSettings] = useState(DEFAULT_CURRENCY_SETTINGS);

  useEffect(() => {
    getCurrencySettings().then(setSettings);
  }, []);

  return {
    currency: settings.currency,
    symbol: getCurrencySymbol(settings.currency),
    format: (amount: number) => formatCurrencyWith(amount, settings)
  };
};
