/** Amount fields are prefixed with the configured symbol, not a hard-coded `$`. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { getSetting } = vi.hoisted(() => ({ getSetting: vi.fn() }));

vi.mock('@/services/sqlite.svc', () => ({
  sqliteService: { isReady: () => true, getSetting, setSetting: vi.fn() }
}));
vi.mock('@/utils/api', () => ({ authenticatedFetch: vi.fn(), getToken: () => 't', API_BASE: '/api' }));

import { ExpenseForm } from '@/components/expenses/ExpenseForm';
import { ShippingSettings } from '@/components/settings/ShippingSettings';
import { clearCurrencyCache } from '@/utils/formatting';

beforeEach(() => {
  vi.clearAllMocks();
  clearCurrencyCache();
  getSetting.mockImplementation(async (key: string) => key === 'currency_format_settings'
    ? { currency: 'GBP', symbolPosition: 'before', decimalPlaces: 2, thousandsSeparator: ',', decimalSeparator: '.' }
    : [{ id: 's1', name: 'Courier', amount: 5, isDefault: true }]);
});

describe('currency symbol on amount fields', () => {
  it('follows the setting on the expense form', async () => {
    render(
      <MemoryRouter>
        <ExpenseForm onSave={() => {}} onCancel={() => {}} />
      </MemoryRouter>
    );

    expect(await screen.findByText('£')).toBeInTheDocument();
    expect(screen.queryByText('$')).not.toBeInTheDocument();
  });

  it('follows the setting on saved shipping rates', async () => {
    render(<ShippingSettings />);

    expect(await screen.findByText('£5.00')).toBeInTheDocument();
    expect(screen.queryByText(/\$/)).not.toBeInTheDocument();
  });
});
