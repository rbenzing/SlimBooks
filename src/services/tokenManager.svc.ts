// Activity-aware token expiry monitoring service
import { log, warn } from '@/utils/logger.util';
import {
  getRefreshToken,
  getToken,
  getTokenPayload,
  isAuthenticated
} from '@/utils/api/auth.util';
import { refreshAccessToken } from '@/utils/api/refresh.util';

export class TokenManagerService {
  private static instance: TokenManagerService;
  private checkInterval: NodeJS.Timeout | null = null;
  private readonly CHECK_INTERVAL_MS = 60000; // Check every minute (less frequent)
  private readonly RENEWAL_THRESHOLD_MS = 5 * 60 * 1000; // Renew an active session this long before expiry
  private readonly ACTIVITY_THRESHOLD_MS = 2 * 60 * 1000; // Consider user active if activity within 2 minutes
  private onTokenExpired?: () => void;
  
  // Activity tracking
  private lastActivityTime: number = Date.now();
  private activityListeners: (() => void)[] = [];
  private isTrackingActivity: boolean = false;

  static getInstance(): TokenManagerService {
    if (!TokenManagerService.instance) {
      TokenManagerService.instance = new TokenManagerService();
    }
    return TokenManagerService.instance;
  }

  /**
   * Start monitoring token expiration. An active user's token is renewed before
   * it runs out, an idle one's when it has; `onExpired` is only for a session
   * that cannot be renewed.
   */
  startMonitoring(onExpired: () => void) {
    this.onTokenExpired = onExpired;

    // Clear any existing interval
    if (this.checkInterval) {
      clearInterval(this.checkInterval);
    }

    // Start activity tracking
    this.startActivityTracking();

    // Start checking token expiry time
    this.checkInterval = setInterval(() => {
      this.checkTokenExpiry();
    }, this.CHECK_INTERVAL_MS);

    // Perform immediate check
    this.checkTokenExpiry();
  }

  /**
   * Stop monitoring token expiration
   */
  stopMonitoring() {
    if (this.checkInterval) {
      clearInterval(this.checkInterval);
      this.checkInterval = null;
    }

    // Stop activity tracking
    this.stopActivityTracking();

    this.onTokenExpired = undefined;
  }

  /**
   * Activity-aware token expiry check
   */
  private checkTokenExpiry() {
    const token = getToken();
    if (!token) {
      return; // No token to check
    }

    // Simple JWT payload decode without verification
    const payload = getTokenPayload(token);
    if (!payload || !payload.exp) {
      warn('Invalid token format - no expiry found');
      return;
    }

    // Check if token has expired
    const now = Math.floor(Date.now() / 1000);
    const timeUntilExpiry = (payload.exp - now) * 1000; // Convert to milliseconds

    if (timeUntilExpiry <= 0) {
      this.handleTokenExpiration();
    } else if (timeUntilExpiry <= this.RENEWAL_THRESHOLD_MS && this.isUserActive()) {
      this.refreshToken();
    }
  }

  /**
   * An expired token is renewed if it can be; otherwise the session is over.
   */
  private handleTokenExpiration() {
    if (!getRefreshToken()) {
      this.onTokenExpired?.();
      return;
    }

    // Only a refusal ends the session; otherwise the next check asks again.
    refreshAccessToken().then(result => {
      if (result === 'refused') {
        log('Token expired and could not be renewed');
        this.onTokenExpired?.();
      }
    });
  }

  /**
   * Get time until token expiration in milliseconds - simple version
   */
  getTimeUntilExpiry(): number | null {
    const token = getToken();
    if (!token) return null;

    const payload = getTokenPayload(token);
    if (!payload || !payload.exp) return null;

    const now = Math.floor(Date.now() / 1000);
    return Math.max(0, (payload.exp - now) * 1000);
  }

  /**
   * Check if the stored token is missing or expired
   */
  isTokenExpired(): boolean {
    return !isAuthenticated();
  }

  /**
   * Refresh the current token using the refresh token
   */
  async refreshToken(): Promise<boolean> {
    if (!getRefreshToken()) {
      warn('No refresh token available');
      return false;
    }

    // Shared with the fetch layer's 401 handling, so a refresh triggered by
    // expiry monitoring and one triggered by a 401 collapse into one request.
    const refreshed = await refreshAccessToken() === 'renewed';

    if (!refreshed) {
      warn('Token refresh failed');
    }

    return refreshed;
  }

  /**
   * Start tracking user activity
   */
  private startActivityTracking() {
    if (this.isTrackingActivity) {
      return; // Already tracking
    }

    this.isTrackingActivity = true;
    this.lastActivityTime = Date.now();

    // Track various user activities
    const events = ['mousedown', 'mousemove', 'keypress', 'scroll', 'touchstart', 'click'];
    
    events.forEach(event => {
      const listener = () => this.registerActivity();
      document.addEventListener(event, listener, { passive: true });
      this.activityListeners.push(() => document.removeEventListener(event, listener));
    });

    // Track focus events
    const focusListener = () => this.registerActivity();
    window.addEventListener('focus', focusListener);
    this.activityListeners.push(() => window.removeEventListener('focus', focusListener));
  }

  /**
   * Stop tracking user activity
   */
  private stopActivityTracking() {
    if (!this.isTrackingActivity) {
      return;
    }

    this.isTrackingActivity = false;
    
    // Remove all event listeners
    this.activityListeners.forEach(removeListener => removeListener());
    this.activityListeners = [];
  }

  /**
   * Register user activity
   */
  registerActivity() {
    this.lastActivityTime = Date.now();
  }

  /**
   * Get last activity time
   */
  getLastActivityTime(): number {
    return this.lastActivityTime;
  }

  /**
   * Check if user has been active recently
   */
  isUserActive(): boolean {
    const timeSinceActivity = Date.now() - this.lastActivityTime;
    return timeSinceActivity <= this.ACTIVITY_THRESHOLD_MS;
  }

  /**
   * Get token information for debugging - enhanced version
   */
  getTokenInfo(): {
    hasToken: boolean;
    expiresAt?: Date;
    timeUntilExpiry?: number;
    isExpired?: boolean;
    lastActivityTime?: Date;
    isUserActive?: boolean;
    timeSinceActivity?: number;
  } {
    const token = getToken();
    if (!token) {
      return { hasToken: false };
    }

    const payload = getTokenPayload(token);
    if (!payload || !payload.exp) {
      return { hasToken: true, isExpired: true };
    }

    const expiresAt = new Date(payload.exp * 1000);
    const timeUntilExpiry = this.getTimeUntilExpiry();
    const isExpired = this.isTokenExpired();
    const timeSinceActivity = Date.now() - this.lastActivityTime;

    return {
      hasToken: true,
      expiresAt,
      timeUntilExpiry: timeUntilExpiry || 0,
      isExpired,
      lastActivityTime: new Date(this.lastActivityTime),
      isUserActive: this.isUserActive(),
      timeSinceActivity
    };
  }
}