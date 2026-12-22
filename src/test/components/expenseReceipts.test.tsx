/** Receipts are real files: queued, uploaded, listed and downloaded. */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { authenticatedFetch, apiPost, apiPut, apiDelete, toastError } = vi.hoisted(() => ({
  authenticatedFetch: vi.fn(), apiPost: vi.fn(), apiPut: vi.fn(), apiDelete: vi.fn(), toastError: vi.fn()
}));

vi.mock('@/utils/api', () => ({ authenticatedFetch, apiPost, apiPut, apiDelete, getToken: () => 't', API_BASE: '/api' }));
vi.mock('@/services/sqlite.svc', () => ({ sqliteService: { isReady: () => false, getSetting: vi.fn() } }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: toastError } }));
vi.mock('@/hooks/useFiscalSettings.hook', () => ({ useFiscalSettings: () => ({ fiscalYearStartMonth: 1 }) }));
vi.mock('@/hooks/useRememberedPeriod.hook', () => ({ useRememberedPeriod: () => ['this_year', undefined, vi.fn()] }));

import { ExpenseForm } from '@/components/expenses/ExpenseForm';
import { ExpenseManagement } from '@/components/ExpenseManagement';
import { ReceiptList } from '@/components/expenses/ReceiptList';

const json = (body: unknown) => ({ ok: true, json: async () => body }) as Response;
const stored = { id: 7, expense_id: 3, filename: 'lunch.pdf', content_type: 'application/pdf', size: 2048 };
const photo = new File(['x'], 'lunch.jpg', { type: 'image/jpeg' });

const chooseFiles = (container: HTMLElement, ...files: File[]) =>
  fireEvent.change(container.querySelector('input[type=file]')!, { target: { files } });

const fill = (container: HTMLElement) => {
  fireEvent.change(screen.getByPlaceholderText(/office depot/i), { target: { value: 'Cafe' } });
  fireEvent.change(container.querySelector('input[type=number]')!, { target: { value: '12' } });
};

beforeEach(() => {
  vi.clearAllMocks();
  authenticatedFetch.mockResolvedValue(json({ success: true, data: [] }));
});

describe('the expense form', () => {
  it('hands over every chosen receipt with the expense', async () => {
    const onSave = vi.fn();
    const { container } = render(<MemoryRouter><ExpenseForm onSave={onSave} onCancel={() => {}} /></MemoryRouter>);
    const slip = new File(['y'], 'slip.pdf', { type: 'application/pdf' });

    fill(container);
    chooseFiles(container, photo);
    chooseFiles(container, slip);
    fireEvent.submit(container.querySelector('form')!);

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ vendor: 'Cafe' }), [photo, slip]);
    expect(onSave.mock.calls[0]![0]).not.toHaveProperty('receipt_url');
  });

  it('turns away a file it could not store, and says why', () => {
    const onSave = vi.fn();
    const { container } = render(<MemoryRouter><ExpenseForm onSave={onSave} onCancel={() => {}} /></MemoryRouter>);
    const huge = new File([new Uint8Array(10 * 1024 * 1024 + 1)], 'huge.png', { type: 'image/png' });
    const text = new File(['z'], 'notes.txt', { type: 'text/plain' });

    fill(container);
    chooseFiles(container, huge, text);
    fireEvent.submit(container.querySelector('form')!);

    expect(toastError).toHaveBeenCalledTimes(2);
    expect(onSave).toHaveBeenCalledWith(expect.anything(), []);
  });
});

describe('saving an expense with a receipt', () => {
  afterEach(() => { authenticatedFetch.mockReset(); });

  it('uploads the file to the expense just created', async () => {
    authenticatedFetch.mockResolvedValue(json({ success: true, data: { data: [] } }));
    apiPost.mockResolvedValue({ success: true, data: { id: 41 } });
    const { container } = render(<MemoryRouter><ExpenseManagement /></MemoryRouter>);

    fireEvent.click(await screen.findByRole('button', { name: /add expense/i }));
    fill(container);
    chooseFiles(container, photo);
    fireEvent.submit(container.querySelector('form')!);

    await waitFor(() => expect(authenticatedFetch).toHaveBeenCalledWith(
      '/api/expenses/41/receipts', expect.objectContaining({ method: 'POST' })));
    const sent = authenticatedFetch.mock.calls.find(([url]) => url === '/api/expenses/41/receipts')![1] as RequestInit;
    expect((sent.body as FormData).get('receipt')).toBeInstanceOf(File);
  });
});

describe('the receipt list', () => {
  beforeEach(() => {
    authenticatedFetch.mockImplementation(async (url: string) =>
      url === '/api/expenses/3/receipts'
        ? json({ success: true, data: [stored] })
        : ({ ok: true, blob: async () => new Blob(['pdf']) }) as Response);
  });

  it('downloads a receipt through the signed-in request', async () => {
    const createObjectURL = vi.fn(() => 'blob:receipt');
    Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    render(<ReceiptList expenseId={3} canRemove={false} />);

    fireEvent.click(await screen.findByRole('button', { name: /lunch\.pdf/i }));

    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(authenticatedFetch).toHaveBeenCalledWith('/api/expenses/3/receipts/7');
    click.mockRestore();
  });

  it('offers removal only where it is allowed', async () => {
    const { rerender } = render(<ReceiptList expenseId={3} canRemove={false} />);
    await screen.findByRole('button', { name: /lunch\.pdf/i });
    expect(screen.queryByRole('button', { name: /remove/i })).not.toBeInTheDocument();

    rerender(<ReceiptList expenseId={3} canRemove />);

    expect(screen.getByRole('button', { name: /remove lunch\.pdf/i })).toBeInTheDocument();
  });
});
