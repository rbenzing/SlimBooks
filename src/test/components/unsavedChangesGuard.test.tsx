/**
 * The sidebar's copy of the unsaved-changes guard was hard-coded as dirty, so
 * an untouched invoice warned on reload, close and every sidebar click.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { ResponsiveSidebar } from '@/components/ResponsiveSidebar';
import { useFormNavigation } from '@/hooks/useFormNavigation';

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ user: { role: 'admin', name: 'Ada' }, logout: vi.fn() }) }));
vi.mock('@/hooks/useSettings.hook', () => ({ useCompanySettings: () => ({ settings: {}, isLoading: false }) }));

const Form = ({ isDirty }: { isDirty: boolean }) => {
  useFormNavigation({ isDirty, isEnabled: true, entityType: 'invoice' });
  return null;
};

const show = (isDirty: boolean) =>
  render(
    <MemoryRouter initialEntries={['/invoices/create']}>
      <ResponsiveSidebar />
      <Form isDirty={isDirty} />
    </MemoryRouter>
  );

const warnsOnLeave = () => {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);
  return event.defaultPrevented;
};

const clickClients = () => fireEvent.click(screen.getAllByText('Clients')[0]!);

describe('leaving an invoice form', () => {
  it('asks nothing when nothing has changed', () => {
    show(false);

    expect(warnsOnLeave()).toBe(false);
    clickClients();
    expect(document.querySelector('dialog[open]')).toBeNull();
  });

  it('asks first when the form has changes', () => {
    show(true);

    expect(warnsOnLeave()).toBe(true);
    clickClients();
    expect(document.querySelector('dialog[open]')?.textContent).toContain('Unsaved Changes');
  });
});
