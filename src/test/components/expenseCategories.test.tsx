/** The category a person picks decides the tax line, so every screen offers the same list. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type { Expense } from '@/types';
import { EXPENSE_CATEGORIES } from '@/types';

const { authenticatedFetch } = vi.hoisted(() => ({ authenticatedFetch: vi.fn() }));

vi.mock('@/utils/api', () => ({
  authenticatedFetch, apiPost: vi.fn(), apiPut: vi.fn(), apiDelete: vi.fn(), getToken: () => 't', API_BASE: '/api'
}));
vi.mock('@/services/sqlite.svc', () => ({ sqliteService: { isReady: () => false, getSetting: vi.fn() } }));
vi.mock('@/hooks/useFiscalSettings.hook', () => ({ useFiscalSettings: () => ({ fiscalYearStartMonth: 1 }) }));
vi.mock('@/hooks/useRememberedPeriod.hook', () => ({ useRememberedPeriod: () => ['this_year', undefined, vi.fn()] }));

import { ExpenseForm } from '@/components/expenses/ExpenseForm';
import { ExpenseManagement } from '@/components/ExpenseManagement';

const old = {
  id: 1, date: '2026-02-01', vendor: 'Club', category: 'Meals & Entertainment', amount: 80,
  status: 'pending', created_at: 0, updated_at: 0
} as Expense;

const categorySelect = () => screen.getByRole('option', { name: 'Office Supplies' }).closest('select')!;
const options = (select: HTMLElement) => within(select).getAllByRole('option').map(option => option.textContent);

beforeEach(() => {
  vi.clearAllMocks();
  authenticatedFetch.mockResolvedValue({
    ok: true,
    json: async () => ({ success: true, data: { data: [old] } })
  });
});

describe('the expense form', () => {
  it('says where the chosen category goes on the return', () => {
    render(<MemoryRouter><ExpenseForm onSave={() => {}} onCancel={() => {}} /></MemoryRouter>);

    fireEvent.change(categorySelect(), { target: { value: 'Meals' } });

    expect(screen.getByText('Schedule C line 24b, Deductible meals. 50% deductible.')).toBeInTheDocument();
  });

  it('keeps an older category selected and asks for it to be split', () => {
    render(<MemoryRouter><ExpenseForm expense={old} onSave={() => {}} onCancel={() => {}} /></MemoryRouter>);

    expect(categorySelect()).toHaveValue('Meals & Entertainment');
    expect(screen.getByText(/Meals or Entertainment/)).toBeInTheDocument();
  });
});

describe('the expense list', () => {
  it('filters by every category on offer, and any older one in the books', async () => {
    render(<MemoryRouter><ExpenseManagement /></MemoryRouter>);
    await screen.findByText('Club');

    const filter = screen.getByRole('option', { name: 'All Categories' }).closest('select')!;

    expect(options(filter)).toEqual(['All Categories', ...EXPENSE_CATEGORIES, 'Meals & Entertainment']);
  });

  it('can move selected expenses to any category', async () => {
    render(<MemoryRouter><ExpenseManagement /></MemoryRouter>);
    await screen.findByText('Club');

    fireEvent.click(screen.getAllByRole('checkbox')[1]!);
    const bulk = screen.getByRole('option', { name: 'Select category...' }).closest('select')!;

    expect(options(bulk)).toEqual(['Select category...', ...EXPENSE_CATEGORIES]);
  });
});
