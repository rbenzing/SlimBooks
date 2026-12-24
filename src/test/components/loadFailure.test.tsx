/**
 * A screen that could not load must say so. Zeroes and "nothing yet" read as
 * facts about the books, and figures left from an earlier range read as this
 * range's.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const { authenticatedFetch, listUsers } = vi.hoisted(() => ({
  authenticatedFetch: vi.fn(),
  listUsers: vi.fn()
}));

vi.mock('@/utils/api', () => ({
  authenticatedFetch, apiGet: vi.fn(), apiPost: vi.fn(), apiPut: vi.fn(), apiDelete: vi.fn(),
  getToken: () => 't', API_BASE: '/api'
}));
vi.mock('@/services/users.svc', () => ({ usersService: { list: listUsers } }));
vi.mock('@/services/sqlite.svc', () => ({
  sqliteService: { isReady: () => true, getSetting: vi.fn(async () => null) }
}));
vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ isAdmin: true, user: { id: 1 }, logout: vi.fn() })
}));
vi.mock('@/hooks/useStatCards.hook', () => ({ useShowStatCards: () => true }));
vi.mock('@/hooks/useCurrency.hook', () => ({
  useCurrency: () => ({ currency: 'USD', symbol: '$', format: (value: number) => `$${value}` })
}));
vi.mock('@/hooks/useFiscalSettings.hook', () => ({
  useFiscalSettings: () => ({ fiscalYearStartMonth: 1, accountingMethod: 'accrual', isLoaded: true })
}));
vi.mock('@/components/ui/FormattedCurrency', () => ({
  FormattedCurrency: ({ amount }: { amount: number }) => <span>${amount}</span>
}));
vi.mock('@/components/BackupStatus', () => ({ BackupWarning: () => null }));
vi.mock('@/components/DashboardChart', () => ({ DashboardChart: () => null, default: () => null }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

import { ClientManagement } from '@/components/ClientManagement';
import { ExpenseManagement } from '@/components/ExpenseManagement';
import { PaymentManagement } from '@/components/PaymentManagement';
import { UserManagement } from '@/components/UserManagement';
import { InvoicesTab } from '@/components/invoices/InvoicesTab';
import { TemplatesTab } from '@/components/invoices/TemplatesTab';
import { DashboardOverview } from '@/components/DashboardOverview';
import { ReportsManagement } from '@/components/ReportsManagement';
import { EditClientPage } from '@/components/clients/EditClientPage';
import { ExpenseReport } from '@/components/reports/ExpenseReport';

const json = (body: unknown) => ({ ok: true, status: 200, json: async () => body }) as Response;
const mount = (ui: React.ReactElement, path = '/') =>
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>
    </QueryClientProvider>
  );

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  authenticatedFetch.mockRejectedValue(new Error('HTTP 500'));
  listUsers.mockRejectedValue(new Error('HTTP 500'));
});
afterEach(() => vi.restoreAllMocks());

describe('a screen whose data could not be loaded', () => {
  it.each([
    ['Clients', ClientManagement],
    ['Expenses', ExpenseManagement],
    ['Payments', PaymentManagement],
    ['Users', UserManagement],
    ['Invoices', InvoicesTab],
    ['Recurring templates', TemplatesTab],
    ['Dashboard', DashboardOverview],
    ['Saved reports', ReportsManagement]
  ])('%s says so', async (_name, Screen) => {
    mount(<Screen />);

    expect((await screen.findByRole('alert')).textContent).toMatch(/could not load/i);
  });
});

describe('the client edit page', () => {
  it('offers no form to save over the client it could not read', async () => {
    const { Routes, Route } = await import('react-router-dom');
    mount(
      <Routes><Route path="/clients/edit/:id" element={<EditClientPage />} /></Routes>,
      '/clients/edit/5'
    );

    expect((await screen.findByRole('alert')).textContent).toMatch(/could not load/i);
    expect(screen.queryByRole('button', { name: /save client/i })).toBeNull();
  });
});

describe('a report that fails for the new dates', () => {
  it('does not keep the old figures under them', async () => {
    authenticatedFetch.mockResolvedValueOnce(json({
      success: true,
      data: { expenses: [], totalAmount: 4321, totalCount: 3, expensesByCategory: {} }
    }));
    const view = mount(<ExpenseReport onBack={() => {}} onSave={() => {}} />);
    await screen.findByText('$4321');

    const start = view.container.querySelector('input[type="date"]')!;
    fireEvent.change(start, { target: { value: '2020-01-01' } });

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeNull());
    expect(screen.queryByText('$4321')).toBeNull();
  });
});

describe('the client summary cards', () => {
  it('count only what the records show', async () => {
    const now = Date.now();
    authenticatedFetch.mockResolvedValue(json({
      success: true,
      data: [
        { id: 1, name: 'New', email: 'n@x.com', created_at: now, updated_at: now },
        { id: 2, name: 'Old', email: 'o@x.com', created_at: Date.parse('2020-01-01'), updated_at: now }
      ]
    }));
    mount(<ClientManagement />);
    await screen.findByText('Old');

    expect(screen.queryByText('94%')).toBeNull();
    expect(screen.queryByText(/response rate|active this month/i)).toBeNull();
    const card = screen.getByText('New This Month').closest('div')!;
    expect(card.textContent).toContain('1');
  });
});
