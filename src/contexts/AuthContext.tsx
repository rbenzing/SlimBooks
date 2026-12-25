
// Authentication context for React application

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { type User, type AuthResponse } from '@/types';
import { AuthService } from '@/services/auth.svc';
import { TokenManagerService } from '@/services/tokenManager.svc';
import {
  clearAuthTokens,
  getToken,
  isTokenExpired,
  setAuthTokens,
  TokenPersistence
} from '@/utils/api/auth.util';
import { refreshAccessToken } from '@/utils/api/refresh.util';
import { toast } from 'sonner';

interface AuthContextType {
  user: User | null;
  loading: boolean;
  login: (email: string, password: string, rememberMe?: boolean) => Promise<AuthResponse>;
  register: (name: string, email: string, password: string, confirmPassword: string) => Promise<AuthResponse>;
  completeSetup: (name: string, email: string, username: string, password: string, setupCode: string) => Promise<AuthResponse>;
  logout: () => void;
  isAuthenticated: boolean;
  isAdmin: boolean;
  refreshUser: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

interface AuthProviderProps {
  children: ReactNode;
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);
  const authService = useMemo(() => AuthService.getInstance(), []);
  const tokenManager = useMemo(() => TokenManagerService.getInstance(), []);

  /** Tears the session down locally. Shared by manual and automatic logout. */
  const clearSession = useCallback(() => {
    setUser(null);
    authService.logout();
    tokenManager.stopMonitoring();
    // Clear tokens from both storages
    clearAuthTokens();
  }, [authService, tokenManager]);

  const handleAutoLogout = useCallback(() => {
    clearSession();
    // Force redirect to login page
    window.location.href = '/login';
  }, [clearSession]);

  // Initialize authentication state
  useEffect(() => {
    const initializeAuth = async () => {
      try {
        setLoading(true);

        // Check for existing session with simple expiry check
        let token = getToken();
        if (token) {
          // An expired access token is replaced while the refresh token lasts.
          if (isTokenExpired(token)) {
            const result = await refreshAccessToken();
            if (result === 'refused') clearAuthTokens();
            token = result === 'renewed' ? getToken() : null;
          }

          if (token) {
            // Token not expired, try to verify with backend
            try {
              const verifiedUser = await authService.verifyToken(token);
              if (verifiedUser) {
                setUser(verifiedUser);
                authService.setCurrentUser(verifiedUser);
              } else {
                // Backend verification failed, clear tokens
                clearAuthTokens();
              }
            } catch (error) {
              // The server could not say, so the tokens stay for the next load.
              console.warn('Token verification failed:', error);
            }
          }
        }
      } catch (error) {
        console.error('Auth initialization error:', error);
      } finally {
        setLoading(false);
      }
    };
    initializeAuth();
  }, [authService]);

  // Activity-aware token expiry monitoring, armed once per session.
  useEffect(() => {
    if (!user) {
      tokenManager.stopMonitoring();
      return;
    }

    tokenManager.startMonitoring(() => {
      // The session could not be renewed - redirect to login
      toast.error('Your session has expired. Please log in again.');
      handleAutoLogout();
    });

    return () => {
      tokenManager.stopMonitoring();
    };
  }, [user, tokenManager, handleAutoLogout]);

  const login = async (email: string, password: string, rememberMe: boolean = false): Promise<AuthResponse> => {
    try {
      const response = await authService.login({ email, password, rememberMe });

      if (response.success && response.user && response.session_token) {
        // Store tokens BEFORE setting user state to ensure they're available for API calls
        setAuthTokens(
          response.session_token,
          response.refresh_token,
          rememberMe ? TokenPersistence.Persistent : TokenPersistence.Session
        );

        // Set user state AFTER tokens are stored
        setUser(response.user);
        authService.setCurrentUser(response.user);
      }

      return response;
    } catch (error) {
      console.error('Login error:', error);
      return { success: false, message: 'Login failed. Please try again.' };
    }
  };

  const register = async (
    name: string,
    email: string,
    password: string,
    confirmPassword: string
  ): Promise<AuthResponse> => {
    try {
      const response = await authService.register({
        name,
        email,
        password,
        confirm_password: confirmPassword
      });

      return response;
    } catch (error) {
      console.error('Registration error:', error);
      return { success: false, message: 'Registration failed. Please try again.' };
    }
  };



  const completeSetup = async (
    name: string, email: string, username: string, password: string, setupCode: string
  ): Promise<AuthResponse> => {
    try {
      const response = await authService.completeSetup({ name, email, username, password, setupCode });

      if (response.success && response.user && response.session_token) {
        setAuthTokens(response.session_token, response.refresh_token, TokenPersistence.Persistent);
        setUser(response.user);
        authService.setCurrentUser(response.user);
      }

      return response;
    } catch (error) {
      console.error('Setup error:', error);
      return { success: false, message: 'Setup failed. Please try again.' };
    }
  };

  const logout = async () => {
    await authService.endSessions();
    clearSession();
  };

  const refreshUser = async () => {
    try {
      const token = getToken();
      if (token && user) {
        const updatedUser = await authService.verifyToken(token);
        if (updatedUser) {
          setUser(updatedUser);
        }
      }
    } catch (error) {
      console.error('Error refreshing user:', error);
    }
  };

  const value: AuthContextType = {
    user,
    loading,
    login,
    register,
    completeSetup,
    logout,
    isAuthenticated: !!user,
    isAdmin: user?.role === 'admin',
    refreshUser
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext);
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
};

// Protected Route component
interface ProtectedRouteProps {
  children: ReactNode;
  requireAdmin?: boolean;
  fallback?: ReactNode;
}

export const ProtectedRoute: React.FC<ProtectedRouteProps> = ({
  children,
  requireAdmin = false,
  fallback
}) => {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-muted-foreground">Loading...</div>
      </div>
    );
  }

  if (!user) {
    // Redirect to login page with current location as state
    return <Navigate to="/login" state={{ from: location }} replace />;
  }

  if (requireAdmin && user.role !== 'admin') {
    return fallback || (
      <div className="min-h-screen bg-background flex items-center justify-center">
        <div className="text-center">
          <h2 className="text-xl font-semibold text-foreground mb-2">Access Denied</h2>
          <p className="text-muted-foreground">You don't have permission to access this page.</p>
        </div>
      </div>
    );
  }

  return <>{children}</>;
};

// Hook for checking permissions
export const usePermissions = () => {
  const { user } = useAuth();

  return {
    canViewAdminPanel: user?.role === 'admin',
    canManageUsers: user?.role === 'admin',
    canManageSettings: user?.role === 'admin',
    canViewReports: !!user,
    canCreateInvoices: !!user,
    canManageClients: !!user,
    canManageExpenses: !!user
  };
};
