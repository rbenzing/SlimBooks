/**
 * AuthContext session-monitoring tests: the monitor is armed once per session,
 * and an expiry it cannot renew signs the user out.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

type ExpiredHandler = () => void;

const {
  startMonitoring,
  stopMonitoring,
  verifyToken,
  getToken,
  isTokenExpired,
  refreshAccessToken
} = vi.hoisted(() => ({
  refreshAccessToken: vi.fn(),
  startMonitoring: vi.fn(),
  stopMonitoring: vi.fn(),
  verifyToken: vi.fn(),
  getToken: vi.fn(),
  isTokenExpired: vi.fn(),
}));

vi.mock('@/services/tokenManager.svc', () => ({
  TokenManagerService: {
    getInstance: () => ({ startMonitoring, stopMonitoring, registerActivity: vi.fn() })
  }
}));

vi.mock('@/services/auth.svc', () => ({
  AuthService: {
    getInstance: () => ({
      verifyToken,
      setCurrentUser: vi.fn(),
      logout: vi.fn(),
      endSessions: vi.fn(),
      login: vi.fn(),
      register: vi.fn()
    })
  }
}));

const { clearAuthTokens } = vi.hoisted(() => ({ clearAuthTokens: vi.fn() }));

vi.mock('@/utils/api/auth.util', () => ({
  getToken,
  isTokenExpired,
  clearAuthTokens,
  setAuthTokens: vi.fn(),
  TokenPersistence: { Persistent: 'persistent', Session: 'session' }
}));

vi.mock('@/utils/api/refresh.util', () => ({ refreshAccessToken }));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn()
  }
}));

import { AuthProvider, useAuth } from '@/contexts/AuthContext';

const Probe = () => {
  const { user, loading } = useAuth();
  if (loading) return <div>loading</div>;
  return <div data-testid="who">{user ? user.email : 'anonymous'}</div>;
};

const renderProvider = () =>
  render(
    <MemoryRouter>
      <AuthProvider>
        <Probe />
      </AuthProvider>
    </MemoryRouter>
  );

describe('AuthContext session monitoring', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getToken.mockReturnValue('a.valid.token');
    isTokenExpired.mockReturnValue(false);
    verifyToken.mockResolvedValue({ id: 1, email: 'admin@slimbooks.app', role: 'admin' });
  });

  it('starts expiry monitoring once for an authenticated user', async () => {
    renderProvider();

    expect(await screen.findByTestId('who')).toHaveTextContent('admin@slimbooks.app');
    await waitFor(() => expect(startMonitoring).toHaveBeenCalledTimes(1));
  });

  it('does not start monitoring when there is no authenticated user', async () => {
    getToken.mockReturnValue(null);

    renderProvider();

    expect(await screen.findByTestId('who')).toHaveTextContent('anonymous');
    expect(startMonitoring).not.toHaveBeenCalled();
  });

  it('logs the user out when the expiry handler fires', async () => {
    renderProvider();
    await waitFor(() => expect(startMonitoring).toHaveBeenCalledTimes(1));

    const onExpired = startMonitoring.mock.calls[0][0] as ExpiredHandler;
    onExpired();

    expect(await screen.findByTestId('who')).toHaveTextContent('anonymous');
  });
});

describe('AuthContext session restore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getToken.mockReturnValue('an.expired.token');
    isTokenExpired.mockReturnValue(true);
    verifyToken.mockResolvedValue({ id: 1, email: 'admin@slimbooks.app', role: 'admin' });
  });

  it('refreshes an expired access token instead of signing out', async () => {
    refreshAccessToken.mockResolvedValue('renewed');

    renderProvider();

    expect(await screen.findByTestId('who')).toHaveTextContent('admin@slimbooks.app');
  });

  it('keeps the tokens when the server cannot say whether they are good', async () => {
    isTokenExpired.mockReturnValue(false);
    verifyToken.mockRejectedValue(new Error('502'));

    renderProvider();

    expect(await screen.findByTestId('who')).toHaveTextContent('anonymous');
    expect(clearAuthTokens).not.toHaveBeenCalled();
  });

  it('keeps the tokens when the refresh could not be asked for', async () => {
    refreshAccessToken.mockResolvedValue('unavailable');

    renderProvider();

    expect(await screen.findByTestId('who')).toHaveTextContent('anonymous');
    expect(clearAuthTokens).not.toHaveBeenCalled();
  });

  it('signs out when the refresh is declined', async () => {
    refreshAccessToken.mockResolvedValue('refused');

    renderProvider();

    expect(await screen.findByTestId('who')).toHaveTextContent('anonymous');
    expect(verifyToken).not.toHaveBeenCalled();
  });
});
