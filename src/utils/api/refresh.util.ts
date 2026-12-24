// Access-token refresh, shared by the fetch layer and the expiry monitor.
//
// Uses raw `fetch` rather than `authenticatedFetch`: the refresh call carries
// the refresh token, not the access token, and routing it through the wrapper
// would let a failing refresh trigger another refresh.

import { getRefreshToken, getTokenPersistence, setToken } from './auth.util';

/** Endpoints that must never trigger a refresh-and-retry of their own. */
export const AUTH_ENDPOINTS = ['/api/auth/refresh-token', '/api/auth/login', '/api/auth/register'] as const;

export const isAuthEndpoint = (url: string): boolean =>
  AUTH_ENDPOINTS.some(endpoint => url.includes(endpoint));

/**
 * `refused` is the server saying this session is over. `unavailable` says
 * nothing about it (rate limit, restart, no network), so nothing may be
 * signed out or thrown away on the strength of it.
 */
export type RefreshResult = 'renewed' | 'refused' | 'unavailable';

/**
 * In-flight refresh. Concurrent 401s await the same request instead of each
 * firing their own.
 */
let inFlight: Promise<RefreshResult> | null = null;

const performRefresh = async (): Promise<RefreshResult> => {
  const refreshToken = getRefreshToken();

  if (!refreshToken) {
    return 'refused';
  }

  try {
    const response = await fetch('/api/auth/refresh-token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: refreshToken })
    });

    if (!response.ok) {
      return [400, 401, 403].includes(response.status) ? 'refused' : 'unavailable';
    }

    const result = await response.json();

    if (result?.success && result.data?.token) {
      // Honour the original remember-me choice.
      setToken(result.data.token, getTokenPersistence());

      return 'renewed';
    }

    return 'unavailable';
  } catch {
    return 'unavailable';
  }
};

/**
 * Exchanges the stored refresh token for a new access token.
 */
export const refreshAccessToken = async (): Promise<RefreshResult> => {
  if (!inFlight) {
    inFlight = performRefresh().finally(() => {
      inFlight = null;
    });
  }

  return inFlight;
};
