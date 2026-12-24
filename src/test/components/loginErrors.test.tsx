/** A refused sign-in says why, and offers a way past an unverified address. */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const { login, resendVerification } = vi.hoisted(() => ({
  login: vi.fn(),
  resendVerification: vi.fn(async () => ({ success: true, message: 'Verification email sent' }))
}));
vi.mock('@/contexts/AuthContext', () => ({ useAuth: () => ({ login, isAuthenticated: false, loading: false }) }));
vi.mock('@/services/auth.svc', () => ({ AuthService: { getInstance: () => ({ resendVerification }) } }));
vi.mock('@/hooks/useProjectSettings', () => ({ useProjectSettings: () => ({ settings: undefined }) }));
vi.mock('@/hooks/useRuntimeConfig.hook', () => ({ useRuntimeConfig: () => ({ data: undefined }) }));

import { LoginPage } from '@/pages/LoginPage';

describe('LoginPage', () => {
  it('offers to resend the verification email', async () => {
    login.mockResolvedValue({ success: false, message: 'Please verify your email address', requires_email_verification: true });
    render(<MemoryRouter><LoginPage /></MemoryRouter>);
    fireEvent.change(screen.getByLabelText(/email address/i), { target: { value: 'ada@example.com' } });
    fireEvent.change(screen.getByLabelText(/^password/i), { target: { value: 'secret' } });
    fireEvent.click(screen.getByRole('button', { name: /sign in/i }));

    fireEvent.click(await screen.findByRole('button', { name: /resend verification/i }));

    expect(await screen.findByText('Verification email sent')).toBeInTheDocument();
    expect(resendVerification).toHaveBeenCalledWith('ada@example.com');
  });
});
