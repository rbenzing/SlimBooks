/** Self-registration is closed unless the server says otherwise. */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { LoginPage } from '@/pages/LoginPage';
import { RegisterPage } from '@/pages/RegisterPage';

const config = vi.hoisted(() => ({ signup: false }));

vi.mock('@/contexts/AuthContext', () => ({
  useAuth: () => ({ login: vi.fn(), register: vi.fn(), isAuthenticated: false, loading: false })
}));
vi.mock('@/hooks/useProjectSettings', () => ({ useProjectSettings: () => ({ settings: null }) }));
vi.mock('@/hooks/useRuntimeConfig.hook', () => ({
  useRuntimeConfig: () => ({ data: { features: { signup: config.signup } } })
}));

const at = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/register" element={<RegisterPage />} />
    </Routes>
  </MemoryRouter>
);

describe('self-registration', () => {
  beforeEach(() => { config.signup = false; });

  it('is not offered on the sign-in page when closed', () => {
    at('/login');
    expect(screen.queryByRole('link', { name: 'Sign up' })).toBeNull();
  });

  it('is offered when open', () => {
    config.signup = true;
    at('/login');
    expect(screen.getByRole('link', { name: 'Sign up' })).toBeInTheDocument();
  });

  it('sends a visitor to the register page back to sign-in when closed', () => {
    at('/register');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  });
});
