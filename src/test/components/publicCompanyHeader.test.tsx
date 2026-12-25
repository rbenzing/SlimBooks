import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { CompanyHeader } from '@/components/invoices/CompanyHeader';

const { useCompanySettings } = vi.hoisted(() => ({
  useCompanySettings: vi.fn(() => ({ settings: {}, isLoading: false }))
}));

vi.mock('@/hooks/useSettings.hook', () => ({ useCompanySettings }));

describe('CompanyHeader on a public invoice', () => {
  it('does not ask for settings nobody signed out may read', () => {
    render(<CompanyHeader companyLogo={null} companySettings={{ companyName: 'Acme' } as never} />);

    expect(screen.getByText('Acme')).toBeInTheDocument();
    expect(useCompanySettings).not.toHaveBeenCalled();
  });
});
