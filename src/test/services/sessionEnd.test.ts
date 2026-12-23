/** Signing out tells the server, and a new session replaces a revoked one. */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { AuthService } from '@/services/auth.svc';
import { usersService } from '@/services/users.svc';
import { getToken, isTokenExpired, setAuthTokens } from '@/utils/api/auth.util';
import { refreshAccessToken } from '@/utils/api/refresh.util';
import { authenticatedFetch } from '@/utils/api';

vi.mock('@/utils/api/auth.util', () => ({
  getToken: vi.fn(),
  isTokenExpired: vi.fn(),
  setAuthTokens: vi.fn(),
  getTokenPersistence: vi.fn(() => 'session')
}));
vi.mock('@/utils/api/refresh.util', () => ({ refreshAccessToken: vi.fn() }));
vi.mock('@/utils/api', () => ({ API_BASE: '/api', authenticatedFetch: vi.fn() }));

const fetchMock = vi.mocked(fetch);

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(getToken).mockReturnValue('access');
  vi.mocked(isTokenExpired).mockReturnValue(false);
  fetchMock.mockResolvedValue({ ok: true } as Response);
});

describe('endSessions', () => {
  it('asks the server to revoke with the current token', async () => {
    await AuthService.getInstance().endSessions();

    expect(fetchMock).toHaveBeenCalledWith('/api/auth/logout', {
      method: 'POST',
      headers: { Authorization: 'Bearer access' }
    });
  });

  it('renews an expired token first, so the refresh token is revoked too', async () => {
    vi.mocked(isTokenExpired).mockReturnValue(true);

    await AuthService.getInstance().endSessions();

    expect(refreshAccessToken).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalled();
  });

  it('still lets you sign out when the server cannot be reached', async () => {
    fetchMock.mockRejectedValue(new Error('offline'));

    await expect(AuthService.getInstance().endSessions()).resolves.toBeUndefined();
  });
});

describe('resetting your own password', () => {
  it('stores the session the server returns', async () => {
    vi.mocked(authenticatedFetch).mockResolvedValue({
      ok: true,
      json: async () => ({ data: { token: 't2', refreshToken: 'r2' } })
    } as Response);

    await usersService.resetPassword(1, 'new phrase', 'old phrase');

    expect(setAuthTokens).toHaveBeenCalledWith('t2', 'r2', 'session');
  });
});
