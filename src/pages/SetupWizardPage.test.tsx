import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import type * as ReactRouterDom from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SetupWizardPage } from './SetupWizardPage';

const { completeSetup, navigateMock } = vi.hoisted(() => ({
  completeSetup: vi.fn(),
  navigateMock: vi.fn()
}));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ completeSetup })
}));

vi.mock('react-router-dom', async (importOriginal) => {
  const actual = await importOriginal<typeof ReactRouterDom>();
  return { ...actual, useNavigate: () => navigateMock };
});

vi.mock('@/components/settings/CompanySettings', () => ({
  CompanySettings: () => <div>Company settings form</div>
}));

vi.mock('@/components/settings/EmailSettings', () => ({
  EmailSettings: () => <div>Email settings form</div>
}));
vi.mock('@/components/settings/StripeSettingsTab', () => ({
  StripeSettingsTab: () => <div>Stripe settings form</div>
}));
afterEach(() => {
  vi.clearAllMocks();
});

const createQueryClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

const renderWizard = (queryClient: QueryClient = createQueryClient()) =>
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter><SetupWizardPage /></MemoryRouter>
    </QueryClientProvider>
  );

const fillAdminForm = () => {
  fireEvent.change(screen.getByLabelText('Setup code'), { target: { value: 'ABCD-1234-EF56' } });
  fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Ada Admin' } });
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'ada@example.com' } });
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'ada' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'correct horse battery staple' } });
  fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'correct horse battery staple' } });
};

describe('SetupWizardPage', () => {
  it('rejects a mismatched confirmation without calling completeSetup', async () => {
    renderWizard();

    fillAdminForm();
    fireEvent.change(screen.getByLabelText('Confirm password'), { target: { value: 'something else' } });
    fireEvent.click(screen.getByRole('button', { name: /create administrator account/i }));

    expect(await screen.findByText('Passwords do not match')).toBeInTheDocument();
    expect(completeSetup).not.toHaveBeenCalled();
  });

  it('shows the server error and does not advance when setup fails', async () => {
    completeSetup.mockResolvedValue({ success: false, message: 'Setup has already been completed.' });
    renderWizard();

    fillAdminForm();
    fireEvent.click(screen.getByRole('button', { name: /create administrator account/i }));

    expect(await screen.findByText('Setup has already been completed.')).toBeInTheDocument();
    expect(navigateMock).not.toHaveBeenCalled();
  });

  it('sends the setup code from the server log with the account', async () => {
    completeSetup.mockResolvedValue({ success: true, user: { role: 'admin' }, session_token: 'tok' });
    renderWizard();

    fillAdminForm();
    fireEvent.click(screen.getByRole('button', { name: /create administrator account/i }));

    await waitFor(() => expect(completeSetup).toHaveBeenCalledWith(
      'Ada Admin', 'ada@example.com', 'ada', 'correct horse battery staple', 'ABCD-1234-EF56'));
  });

  it('advances to the company step after the admin account is created', async () => {
    completeSetup.mockResolvedValue({ success: true, user: { role: 'admin' }, session_token: 'tok' });
    renderWizard();

    fillAdminForm();
    fireEvent.click(screen.getByRole('button', { name: /create administrator account/i }));

    expect(await screen.findByText('Company information')).toBeInTheDocument();
    expect(navigateMock).not.toHaveBeenCalled();
  });

  const advancePastCompanyStep = async () => {
    fireEvent.click(screen.getByRole('button', { name: /^next$/i }));
    await screen.findByText('Email');
  };

  it('reaches the dashboard by skipping every optional step, invalidating setup-status so AppContent leaves the wizard', async () => {
    completeSetup.mockResolvedValue({ success: true, user: { role: 'admin' }, session_token: 'tok' });
    const queryClient = createQueryClient();
    const invalidateQueriesSpy = vi.spyOn(queryClient, 'invalidateQueries');
    renderWizard(queryClient);

    fillAdminForm();
    fireEvent.click(screen.getByRole('button', { name: /create administrator account/i }));
    await screen.findByText('Company information');

    await advancePastCompanyStep();
    fireEvent.click(screen.getByRole('button', { name: /skip for now/i }));
    await screen.findByText('Stripe');

    fireEvent.click(screen.getByRole('button', { name: /skip for now/i }));
    await waitFor(() => expect(navigateMock).toHaveBeenCalledWith('/dashboard', { replace: true }));

    expect(invalidateQueriesSpy).toHaveBeenCalledWith({ queryKey: ['setup-status'] });
  });

  it('mounts a Toaster so the integration steps can surface save feedback', () => {
    renderWizard();

    expect(screen.getByRole('region', { name: /notifications/i })).toBeInTheDocument();
  });
});
