/** Only an admin can change the company, so nobody else is offered the form. */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CompanySettings } from '@/components/settings/CompanySettings';

const auth = vi.hoisted(() => ({ isAdmin: false }));

vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => auth }));
vi.mock('@/hooks/useSettings.hook', () => ({
  useCompanySettings: () => ({ settings: {}, setSettings: vi.fn(), saveSettings: vi.fn(), isLoading: false, error: null })
}));
vi.mock('@/components/settings/BrandingImageSection', () => ({ BrandingImageSection: () => <button>Upload logo</button> }));
vi.mock('@/components/settings/CompanyDetailsSection', () => ({ CompanyDetailsSection: () => <input aria-label="Company name" /> }));
vi.mock('@/components/settings/TaxRatesSection', () => ({ TaxRatesSection: () => null }));

describe('company settings', () => {
  it('are read only for a user who is not an admin', () => {
    auth.isAdmin = false;
    render(<CompanySettings />);

    expect(screen.getByLabelText('Company name')).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Upload logo' })).toBeDisabled();
    expect(screen.getByText(/Admin access required/)).toBeInTheDocument();
  });

  it('are editable by an admin', () => {
    auth.isAdmin = true;
    render(<CompanySettings />);

    expect(screen.getByLabelText('Company name')).toBeEnabled();
    expect(screen.queryByText(/Admin access required/)).toBeNull();
  });
});
