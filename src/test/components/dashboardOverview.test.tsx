/**
 * DashboardOverview behaviour: the chart must plot the same fiscal span the
 * stat cards total (Defect 2), and choosing "Custom Range" must give the
 * viewer somewhere to enter one (Defect 3) — the plain <select> used to
 * offer the option with no date inputs anywhere on the page.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import type * as UseSettingsHook from '@/hooks/useSettings.hook';

const { authenticatedFetch } = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ isAdmin: false }) }));
vi.mock('@/utils/api', () => ({ authenticatedFetch, API_BASE: '/api' }));

vi.mock('@/services/sqlite.svc', () => ({
  sqliteService: { isReady: () => true, getSetting: vi.fn().mockResolvedValue(null) }
}));

const { companyLoading } = vi.hoisted(() => ({ companyLoading: { value: false } }));

// Fiscal year starting in July makes a January-based chart visibly wrong.
vi.mock('@/hooks/useSettings.hook', async () => {
  const actual = await vi.importActual<typeof UseSettingsHook>('@/hooks/useSettings.hook');
  return {
    ...actual,
    useCompanySettings: () => ({
      settings: { fiscalYearStartMonth: 7, accountingMethod: 'accrual' },
      isLoading: companyLoading.value
    })
  };
});

const { dashboardChartSpy } = vi.hoisted(() => ({ dashboardChartSpy: vi.fn() }));
vi.mock('@/components/DashboardChart', () => ({
  default: (props: unknown) => {
    dashboardChartSpy(props);
    return <div data-testid="dashboard-chart" />;
  }
}));

import { DashboardOverview } from '@/components/DashboardOverview';

beforeEach(() => {
  vi.clearAllMocks();
  companyLoading.value = false;
  authenticatedFetch.mockImplementation((url: string) => {
    if (url.includes('/api/invoices')) {
      return Promise.resolve({ ok: true, json: async () => ({ data: { invoices: [] } }) });
    }
    if (url.includes('/api/clients')) {
      return Promise.resolve({ ok: true, json: async () => ({ data: [] }) });
    }
    if (url.includes('/api/expenses')) {
      return Promise.resolve({ ok: true, json: async () => ({ data: { data: [] } }) });
    }
    return Promise.resolve({ ok: true, json: async () => ({}) });
  });
});

describe('DashboardOverview and the chart agree on a fiscal span', () => {
  it('passes the chart the same fiscal-year-to-date range the stat cards use', async () => {
    render(<DashboardOverview />);

    await waitFor(() => expect(dashboardChartSpy).toHaveBeenCalled());

    const props = dashboardChartSpy.mock.calls[dashboardChartSpy.mock.calls.length - 1][0] as {
      dateRange?: { start: Date; end: Date };
    };

    // Fiscal year starts 1 July, whatever the current year — a January start
    // would mean the chart is still walking the calendar year.
    expect(props.dateRange?.start.getMonth()).toBe(6);
    expect(props.dateRange?.start.getDate()).toBe(1);
  });
});

describe('DashboardOverview custom range', () => {
  it('offers a way to enter a range when Custom Range is chosen', async () => {
    render(<DashboardOverview />);
    await waitFor(() => expect(authenticatedFetch).toHaveBeenCalled());

    expect(document.querySelectorAll('input[type="date"]')).toHaveLength(0);

    const select = screen.getByRole('combobox');
    fireEvent.change(select, { target: { value: 'custom' } });

    await waitFor(() => {
      expect(document.querySelectorAll('input[type="date"]')).toHaveLength(2);
    });
  });
});

describe('DashboardOverview revenue', () => {
  // Until then the method is only the default, which a cash filer is not on.
  it('waits for the settings before asking', async () => {
    companyLoading.value = true;

    render(<DashboardOverview />);
    await waitFor(() => expect(authenticatedFetch).toHaveBeenCalled());

    expect(authenticatedFetch.mock.calls.map(call => call[0])).not.toContain('/api/reports/generate/revenue');
  });

  it('shows what the reports count, on the accounting method in settings, net of refunds', async () => {
    const date = new Date().toLocaleDateString('en-CA');
    authenticatedFetch.mockImplementation((url: string) => Promise.resolve({
      ok: true,
      json: async () => url.includes('/api/reports/generate/revenue')
        ? { success: true, data: [{ date, amount: 500 }, { date, amount: -120 }] }
        : { data: url.includes('/api/invoices') ? { invoices: [] } : url.includes('/api/expenses') ? { data: [] } : [] }
    }));

    render(<DashboardOverview />);

    expect(await screen.findByText('$380.00')).toBeInTheDocument();
    expect(screen.getByText('Credits/Refunds').parentElement).toHaveTextContent('$120.00');
    const [, init] = authenticatedFetch.mock.calls.find(call => call[0] === '/api/reports/generate/revenue')!;
    expect(JSON.parse(init.body).accountingMethod).toBe('accrual');
  });
});

// The tax was never counted as revenue, so passing it on is not a cost.
describe('DashboardOverview expenses', () => {
  it('leaves sales tax paid to the state out of the total', async () => {
    const date = new Date().toLocaleDateString('en-CA');
    authenticatedFetch.mockImplementation((url: string) => Promise.resolve({
      ok: true,
      json: async () => url.includes('/api/expenses')
        ? { data: { data: [
          { id: 1, date, amount: 100, category: 'Travel', status: 'approved' },
          { id: 2, date, amount: 23, category: 'Sales Tax Remitted', status: 'approved' }
        ] } }
        : { data: url.includes('/api/invoices') ? { invoices: [] } : [] }
    }));

    render(<DashboardOverview />);

    expect((await screen.findAllByText('$100.00')).length).toBeGreaterThan(0);
    expect(screen.queryByText('$123.00')).toBeNull();
  });
});
