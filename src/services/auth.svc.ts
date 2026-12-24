// Authentication service for login, registration, and session management
// TODO: Register method needs refactoring to use backend API endpoint /api/auth/register
// TODO: completeLogin method needs to be removed or moved to backend

// REMOVED: import { userOperations } from '@/lib/database';
// Database operations should be done via backend API, not direct DB access
import { getToken, isTokenExpired } from '@/utils/api/auth.util';
import { refreshAccessToken } from '@/utils/api/refresh.util';
import { AuthUtils, API_BASE } from '@/utils/api';
import { 
  type User, 
  type LoginCredentials, 
  type RegisterData, 
  type AuthResponse, 
  DEFAULT_SECURITY_SETTINGS 
} from '@/types';

export class AuthService {
  private static instance: AuthService;
  private currentUser: User | null = null;
  private sessionToken: string | null = null;

  static getInstance(): AuthService {
    if (!AuthService.instance) {
      AuthService.instance = new AuthService();

    }
    return AuthService.instance;
  }


  // User registration - Now uses backend API
  async register(data: RegisterData): Promise<AuthResponse> {
    try {
      // Validate input
      if (!AuthUtils.isValidEmail(data.email)) {
        return { success: false, message: 'Invalid email address' };
      }

      if (data.password !== data.confirm_password) {
        return { success: false, message: 'Passwords do not match' };
      }

      // Call backend registration API
      const response = await fetch(`${API_BASE}/auth/register`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          name: data.name,
          email: data.email,
          password: data.password,
          confirm_password: data.confirm_password
        })
      });

      const result = await response.json();

      if (!response.ok) {
        return {
          success: false,
          message: result.message || result.error || 'Registration failed. Please try again.'
        };
      }

      // Transform backend response to match expected format
      return {
        success: result.success,
        user: result.data?.user,
        message: result.message || 'Registration successful. Please check your email for verification instructions.',
        requires_email_verification: result.requires_email_verification || DEFAULT_SECURITY_SETTINGS.require_email_verification
      };
    } catch (error) {
      console.error('Registration error:', error);
      return { success: false, message: 'Registration failed. Please try again.' };
    }
  }

  // User login
  async login(credentials: LoginCredentials & { rememberMe?: boolean }): Promise<AuthResponse> {
    try {
      const response = await fetch(`${API_BASE}/auth/login`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          email: credentials.email,
          password: credentials.password,
          rememberMe: credentials.rememberMe || false
        })
      });

      const result = await response.json();

      if (!response.ok) {
        // Errors arrive as `error`; the verification refusal also explains itself.
        return {
          success: false,
          message: result.message || result.error || 'Login failed. Please try again.',
          requires_email_verification: result.requires_email_verification
        };
      }

      // Store user and token if login successful
      if (result.success && result.data?.user && result.data?.token) {
        this.currentUser = result.data.user;
        this.sessionToken = result.data.token;

        await this.completeLogin(result.data.user);
        
        // Transform the response to match what AuthContext expects
        return {
          success: result.success,
          user: result.data.user,
          session_token: result.data.token, // Map token to session_token
          refresh_token: result.data.refreshToken,
          message: result.message,
          requires_email_verification: result.requires_email_verification
        };
      }

      return result;
    } catch (error) {
      console.error('Login error:', error);
      return { success: false, message: 'Login failed. Please try again.' };
    }
  }

  async resendVerification(email: string): Promise<{ success: boolean; message: string }> {
    const failed = 'Failed to send the verification email.';
    try {
      const response = await fetch(`${API_BASE}/auth/resend-verification`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ email })
      });
      const result = await response.json();
      return { success: result.success === true, message: result.message || result.error || failed };
    } catch (error) {
      console.error('Resend verification error:', error);
      return { success: false, message: failed };
    }
  }

  // First-admin bootstrap on an empty install. A dedicated endpoint rather
  // than register()+login(): register() does not return a token today (a
  // pre-existing, unrelated gap), and this needs the caller signed in the
  // moment it succeeds so the wizard's later, admin-only steps can save.
  async completeSetup(data: { name: string; email: string; username: string; password: string; setupCode: string }): Promise<AuthResponse> {
    try {
      const response = await fetch(`${API_BASE}/setup`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(data)
      });

      const result = await response.json();

      if (!response.ok) {
        return { success: false, message: result.error || result.message || 'Setup failed. Please try again.' };
      }

      if (result.success && result.data?.user && result.data?.token) {
        this.currentUser = result.data.user;
        this.sessionToken = result.data.token;

        return {
          success: true,
          user: result.data.user,
          session_token: result.data.token,
          refresh_token: result.data.refreshToken,
          message: result.message
        };
      }

      return result;
    } catch (error) {
      console.error('Setup error:', error);
      return { success: false, message: 'Setup failed. Please try again.' };
    }
  }

  // Complete login process - Backend now handles this
  private async completeLogin(user: User): Promise<void> {
    // Backend API already handles updating login attempts and last login time
    // No need for frontend to do this directly
    this.currentUser = user;
  }

  // Token generation is handled entirely by the backend via JWT
  // This ensures proper security and prevents client-side token forgery

  // Get current user
  getCurrentUser(): User | null {
    return this.currentUser;
  }

  // Set current user (for session restoration)
  setCurrentUser(user: User): void {
    this.currentUser = user;
  }

  /** Forget the session in this tab. */
  logout(): void {
    this.currentUser = null;
    this.sessionToken = null;
  }

  /** Have the server refuse every token this account holds. */
  async endSessions(): Promise<void> {
    try {
      // The refresh token outlives the access token, and only a live access
      // token can revoke it.
      const current = getToken();
      if (!current || isTokenExpired(current)) await refreshAccessToken();

      const token = getToken();
      if (!token) return;
      await fetch(`${API_BASE}/auth/logout`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` }
      });
    } catch (error) {
      console.warn('The server could not be told about the sign-out:', error);
    }
  }

  /**
   * Verify session token with server. Null means the server refused it; throws
   * when it could not say, so that nothing is discarded on a guess.
   */
  async verifyToken(token: string): Promise<User | null> {
    const response = await fetch(`${API_BASE}/auth/profile`, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json'
      }
    });

    if (response.status === 401 || response.status === 403) return null;
    if (!response.ok) throw new Error(`Could not check the session: HTTP ${response.status}`);

    const result = await response.json();
    if (!result.success || !result.data) {
      return null;
    }

    const user = result.data;
    this.currentUser = user;
    this.sessionToken = token;
    return user;
  }

  // Check if user is authenticated
  isAuthenticated(): boolean {
    return this.currentUser !== null;
  }

  // Check if user has specific role
  hasRole(role: string): boolean {
    return this.currentUser?.role === role;
  }

  // Check if user is admin
  isAdmin(): boolean {
    return this.hasRole('admin');
  }
}
