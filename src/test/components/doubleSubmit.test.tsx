/**
 * A second click while a save is still in flight must not save twice: the second
 * record is a second payment, expense or recurring bill.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('@/utils/api', () => ({
  authenticatedFetch: vi.fn(async () => ({ ok: true, json: async () => ({ success: true, data: [] }) })),
  getToken: () => 't',
  API_BASE: '/api'
}));
vi.mock('@/hooks/useCurrency.hook', () => ({
  useCurrency: () => ({ symbol: '$', format: (value: number) => `$${value}` })
}));
vi.mock('@/hooks/useFormNavigation', () => ({
  useFormNavigation: () => ({ confirmNavigation: vi.fn(), NavigationGuard: () => null })
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() } }));

import { ClientForm } from '@/components/ClientForm';
import { ExpenseForm } from '@/components/expenses/ExpenseForm';
import { PaymentForm } from '@/components/payments/PaymentForm';
import { TemplateForm } from '@/components/invoices/TemplateForm';
import { UserForm } from '@/components/users/UserForm';

/** A save that has not answered yet, and the way to answer it. */
const pendingSave = () => {
  let finish: () => void = () => {};
  const onSave = vi.fn(() => new Promise<void>(resolve => { finish = resolve; }));
  return { onSave, finish: async () => { await act(async () => { finish(); }); } };
};

const forms: [string, (onSave: () => Promise<void>) => React.ReactElement, RegExp][] = [
  ['ClientForm', onSave => <ClientForm onSave={onSave} onCancel={() => {}} />, /create client/i],
  ['ExpenseForm', onSave => <ExpenseForm onSave={onSave} onCancel={() => {}} />, /save expense/i],
  ['PaymentForm', onSave => <PaymentForm onSave={onSave} onCancel={() => {}} />, /save payment/i],
  ['TemplateForm', onSave => <TemplateForm isOpen onClose={() => {}} onSave={onSave} />, /create template/i],
  ['UserForm', onSave => <UserForm isLastAdmin={false} onSave={onSave} onCancel={() => {}} />, /create user/i]
];

beforeEach(() => {
  vi.clearAllMocks();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe.each(forms)('%s', (_name, build, label) => {
  it('saves once however often it is submitted, until the save answers', async () => {
    const save = pendingSave();
    render(<MemoryRouter>{build(save.onSave)}</MemoryRouter>);
    const button = await screen.findByRole('button', { name: label });
    const form = button.closest('form')!;

    fireEvent.submit(form);
    fireEvent.submit(form);

    expect(save.onSave).toHaveBeenCalledTimes(1);
    expect((button as HTMLButtonElement).disabled).toBe(true);

    await save.finish();
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });
});

describe('ClientForm, editing', () => {
  it('renames the client when the first or last name changes', () => {
    const onSave = vi.fn();
    const client = {
      id: 1, name: 'Jane Doe', first_name: 'Jane', last_name: 'Doe',
      email: 'jane@example.com', created_at: 1, updated_at: 1
    };
    render(<ClientForm client={client} onSave={onSave} onCancel={() => {}} />);

    fireEvent.change(screen.getByDisplayValue('Doe'), { target: { value: 'Smith' } });
    fireEvent.submit(screen.getByRole('button', { name: /update client/i }).closest('form')!);

    expect(onSave).toHaveBeenCalledWith(expect.objectContaining({ name: 'Jane Smith' }));
  });
});
