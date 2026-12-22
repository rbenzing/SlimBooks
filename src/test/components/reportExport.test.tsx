/** Export PDF prints the report on screen: there is no server route to render. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const { authenticatedFetch } = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));

vi.mock('@/utils/api', () => ({ authenticatedFetch, getToken: () => 't', API_BASE: '/api' }));
vi.mock('@/services/sqlite.svc', () => ({ sqliteService: { isReady: () => false, getSetting: vi.fn() } }));
vi.mock('@/hooks/useFiscalSettings.hook', () => ({
  useFiscalSettings: () => ({ fiscalYearStartMonth: 1, accountingMethod: 'accrual' })
}));
vi.mock('@/hooks/useRuntimeConfig.hook', () => ({ useRuntimeConfig: () => ({ data: undefined }) }));

import { ProfitLossReport } from '@/components/reports/ProfitLossReport';
import { InvoiceReport } from '@/components/reports/InvoiceReport';
import { ClientReport } from '@/components/reports/ClientReport';
import { ExpenseReport } from '@/components/reports/ExpenseReport';

beforeEach(() => {
  vi.clearAllMocks();
  window.print = vi.fn();
  authenticatedFetch.mockResolvedValue({ ok: true, json: async () => ({ success: false }) });
});

describe.each([
  ['profit and loss', ProfitLossReport],
  ['invoice', InvoiceReport],
  ['client', ClientReport],
  ['expense', ExpenseReport]
])('%s report', (_name, Report) => {
  it('prints the report when exporting', async () => {
    render(<Report onBack={() => {}} onSave={() => {}} />);

    fireEvent.click(await screen.findByRole('button', { name: /export pdf/i }));

    expect(window.print).toHaveBeenCalled();
  });
});
