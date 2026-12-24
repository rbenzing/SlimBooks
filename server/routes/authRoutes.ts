// Authentication routes for Slimbooks API
// Handles login, registration, password reset, and email verification

import { Router } from 'express';
import {
  login,
  register,
  requestPasswordReset,
  resetPassword,
  verifyEmail,
  resendVerification,
  refreshToken,
  getProfile,
  updateProfile,
  changePassword,
  logout
} from '../controllers/index.js';
import {
  requireAuth,
  createLoginRateLimit,
  createGeneralRateLimit,
  validateRequest,
  validationSets
} from '../middleware/index.js';
import { serverConfig } from '../config/index.js';
import type { Runtime } from '../runtime/types.js';

/**
 * Build the authentication router.
 *
 * A factory because registration is feature-gated, and the gate lives on the
 * runtime. `FEATURE_SIGNUP` and its tri-state resolution already existed;
 * nothing read the answer, so an operator who set `FEATURE_SIGNUP=off` still
 * had an open registration form. Under ADR-0003, `off` means the route is not
 * mounted at all rather than mounted and refusing.
 */
export const createAuthRoutes = (runtime: Runtime): Router => {
  const router: Router = Router();

  // Apply login rate limiting to authentication endpoints
  const loginRateLimit = createLoginRateLimit();

  // Its own count: failed sign-ins must not stop a signed-in browser renewing.
  const refreshRateLimit = createLoginRateLimit(
    serverConfig.rateLimiting.loginWindowMs,
    serverConfig.rateLimiting.loginMaxRequests * 6
  );

  // User login
  router.post('/login',
    loginRateLimit,
    validationSets.login,
    validateRequest,
    login
  );

  // User registration
  if (runtime.features.signup) {
    router.post('/register',
      loginRateLimit,
      validationSets.register,
      validateRequest,
      register
    );
  }

  // Ask for a reset link by email. Its own limiter, counting every request: the
  // login one skips successes, and each success here sends somebody an email.
  router.post('/forgot-password',
    createGeneralRateLimit(
      serverConfig.rateLimiting.loginWindowMs,
      serverConfig.rateLimiting.loginMaxRequests
    ),
    validationSets.forgotPassword,
    validateRequest,
    requestPasswordReset
  );

  // Reset password with token
  router.post('/reset-password',
    loginRateLimit,
    validationSets.resetPassword,
    validateRequest,
    resetPassword
  );

  // Its own limiter for the same reason as forgot-password: each call may send.
  router.post('/resend-verification',
    createGeneralRateLimit(
      serverConfig.rateLimiting.loginWindowMs,
      serverConfig.rateLimiting.loginMaxRequests
    ),
    validationSets.forgotPassword,
    validateRequest,
    resendVerification
  );

  // Verify email with token
  router.post('/verify-email',
    loginRateLimit,
    verifyEmail
  );

  // Refresh JWT token
  router.post('/refresh-token',
    refreshRateLimit,
    refreshToken
  );

  router.post('/logout', requireAuth, logout);

  // Get current user profile (requires authentication)
  router.get('/profile',
    requireAuth,
    getProfile
  );

  // Update user profile (requires authentication)
  router.put('/profile',
    requireAuth,
    updateProfile
  );

  // Change password (requires authentication)
  router.post('/change-password',
    requireAuth,
    validationSets.changePassword,
    validateRequest,
    changePassword
  );

  return router;
};
