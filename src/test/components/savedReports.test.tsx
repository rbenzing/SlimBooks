/** A saved report opens with the figures it was saved with. */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

const saved = {
  id: 7, name: 'Expense Report - January', type: 'expense',
  date_range_start: '2026-01-01', date_range_end: '2026-01-31', created_at: 1767225600000,
  data: { expenses: [], totalAmount: 1234.5, totalCount: 3, expensesByCategory: { Travel: 1234.5 } }
};

const { authenticatedFetch } = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));
vi.mock('@/utils/api', () => ({ authenticatedFetch, getToken: () => 't', API_BASE: '/api' }));
vi.mock('@/services/sqlite.svc', () => ({ sqliteService: { isReady: () => false, getSetting: vi.fn() } }));
vi.mock('@/hooks/useFiscalSettings.hook', () => ({
  useFiscalSettings: () => ({ fiscalYearStartMonth: 1, accountingMethod: 'accrual' })
}));

import { ReportsManagement } from '@/components/ReportsManagement';

describe('saved reports', () => {
  it('opens one as it was saved, without recalculating it', async () => {
    authenticatedFetch.mockImplementation(async (url: string) => ({
      ok: true,
      json: async () => ({
        success: true,
        data: url === '/api/reports' ? [{ ...saved, data: JSON.stringify(saved.data) }] : saved
      })
    }));
    render(<ReportsManagement />);

    fireEvent.click(await screen.findByRole('button', { name: 'Open Expense Report - January' }));

    expect((await screen.findAllByText('$1,234.50')).length).toBeGreaterThan(0);
    expect(screen.getByText('Travel')).toBeInTheDocument();
    expect(authenticatedFetch.mock.calls.map(call => call[0])).toEqual(['/api/reports', '/api/reports/7']);
    // It is a record: nothing to re-run and nothing to save again.
    expect(screen.queryByRole('button', { name: /save report/i })).not.toBeInTheDocument();
    expect(screen.queryByText('Quick Select')).not.toBeInTheDocument();
  });
});
