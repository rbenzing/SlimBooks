import { sqliteService } from '@/services/sqlite.svc';
import { type TaxRate, type ShippingRate } from '@/types';

/** The tax and shipping rates saved in settings; empty when there are none. */
export const loadRateSettings = async (): Promise<{ taxRates: TaxRate[]; shippingRates: ShippingRate[] }> => {
  if (!sqliteService.isReady()) return { taxRates: [], shippingRates: [] };

  const [taxRates, shippingRates] = await Promise.all([
    sqliteService.getSetting('tax_rates', 'tax'),
    sqliteService.getSetting('shipping_rates', 'shipping')
  ]);

  return {
    taxRates: (taxRates as TaxRate[] | null) ?? [],
    shippingRates: (shippingRates as ShippingRate[] | null) ?? []
  };
};
