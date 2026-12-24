// Authentication controller for Slimbooks
// Handles login, registration, password reset, and email verification

import { type Request, type Response } from 'express';
import bcrypt from 'bcryptjs';
import { authConfig } from '../config/index.js';
import { authService } from '../services/AuthService.js';
import { tokenService } from '../services/TokenService.js';
import { auditService, actorIp } from '../services/AuditService.js';
import {
  NotFoundError,
  ValidationError,
  AuthenticationError,
  asyncHandler,
  generateToken,
  generateRefreshToken,
  verifyRefreshToken,
  isSessionRevoked
} from '../middleware/index.js';
import { normalizeEmail } from '../utils/emailAddress.util.js';
import { isValidEmail } from '../utils/email.util.js';
import { 
  type LoginRequest, 
  type LoginResponse, 
  type RegisterRequest, 
  type RegisterResponse,
  type RefreshTokenRequest,
  type RefreshTokenResponse 
} from '../types/api.types.js';
import { type UserPublic } from '../types/index.js';
import { emailService } from '../services/EmailService.js';
import { sendPasswordResetEmail, sendVerificationEmail } from '../services/AccountEmailService.js';
import type { Runtime } from '../runtime/types.js';

/**
 * User login
 */
export const login = asyncHandler(async (req: Request<object, LoginResponse, LoginRequest>, res: Response): Promise<void> => {
  const { email, password } = req.body;

  if (!email || !password) {
    throw new ValidationError('Email and password are required');
  }

  // Get user for authentication
  const user = await authService.getUserForAuthentication(email);

  if (!user) {
    // Recorded even though no account matched: a run of these against different
    // addresses is what account enumeration looks like from the log side.
    await auditService.record({
      action: 'auth.login',
      outcome: 'failure',
      actorEmail: email,
      ipAddress: actorIp(req),
      details: { reason: 'no_such_account' }
    });
    throw new AuthenticationError('Invalid email or password');
  }

  // Check if account is locked
  if (authService.isAccountLocked(user)) {
    await auditService.record({
      action: 'auth.login',
      outcome: 'failure',
      actorUserId: user.id,
      actorEmail: user.email,
      ipAddress: actorIp(req),
      details: { reason: 'account_locked' }
    });
    throw new AuthenticationError('Account is temporarily locked due to too many failed login attempts');
  }

  // Verify password
  if (!user.password_hash) {
    throw new AuthenticationError('Invalid email or password');
  }
  const isValidPassword = await bcrypt.compare(password, user.password_hash);
  
  if (!isValidPassword) {
    // Update failed login attempts
    await authService.updateLoginAttempts(user.id, false);
    await auditService.record({
      action: 'auth.login',
      outcome: 'failure',
      actorUserId: user.id,
      actorEmail: user.email,
      ipAddress: actorIp(req),
      details: { reason: 'bad_password' }
    });
    throw new AuthenticationError('Invalid email or password');
  }

  // Reset failed login attempts and update last login
  await authService.updateLoginAttempts(user.id, true);

  await auditService.record({
    action: 'auth.login',
    outcome: 'success',
    actorUserId: user.id,
    actorEmail: user.email,
    ipAddress: actorIp(req)
  });

  // Check if email verification is required
  const requireEmailVerification = await authService.isEmailVerificationRequired();
  if (requireEmailVerification && !user.email_verified) {
    res.status(403).json({
      success: false,
      error: 'Email verification required',
      requires_email_verification: true,
      message: 'Please verify your email address before logging in'
    });
    return;
  }

  // Generate JWT token
  const token = generateToken(user);

  // Remove sensitive data from response
  const { password_hash, two_factor_secret, backup_codes, ...userResponse } = user;

  res.json({
    success: true,
    data: {
      user: userResponse as UserPublic, // Cast to correct type
      token,
      refreshToken: generateRefreshToken(user)
    },
    requires_email_verification: false,
    message: 'Login successful'
  });
});

const mailVerificationLink = async (
  publicUrl: string,
  userId: number,
  email: string,
  name: string
): Promise<void> => {
  const token = await tokenService.createEmailVerificationToken(userId, authConfig.emailTokenExpiry);

  void sendVerificationEmail(
    email,
    name,
    `${publicUrl}/verify-email?token=${token}`,
    authConfig.emailTokenExpiry
  ).catch(error => {
    console.error('Verification email failed:', error);
  });
};

/**
 * User registration
 */
export const register = asyncHandler(async (req: Request<object, RegisterResponse, RegisterRequest>, res: Response): Promise<void> => {
  const { name, email, password } = req.body;

  if (!name || !email || !password) {
    throw new ValidationError('Name, email, and password are required');
  }

  // Setup makes the first account an administrator, and refuses once any exists.
  if (!(await authService.hasAccounts())) {
    throw new ValidationError('Finish setting up this installation before registering');
  }

  // Hash password
  const hashedPassword = await bcrypt.hash(password, authConfig.bcryptRounds);

  // Create user using service
  const userId = await authService.createUser({
    name,
    email,
    password_hash: hashedPassword,
    role: 'user',
    email_verified: 0
  });

  await auditService.record({
    action: 'auth.register',
    outcome: 'success',
    actorUserId: userId,
    actorEmail: email,
    targetType: 'user',
    targetId: userId,
    ipAddress: actorIp(req)
  });

  if (await authService.isEmailVerificationRequired()) {
    await mailVerificationLink((req.app.locals.runtime as Runtime).urls.publicUrl, userId, email, name);
  }

  res.status(201).json({
    success: true,
    data: { id: userId },
    message: 'User registered successfully'
  });
});

/**
 * Look the account up, issue a token and email the link. Runs after the
 * response has gone, so a known address takes no longer to answer than an
 * unknown one.
 */
const mailResetLink = async (email: string, publicUrl: string): Promise<void> => {
  const user = await authService.getUserByEmail(email);
  if (!user) return;

  const token = await tokenService.createPasswordResetToken(user.id, authConfig.passwordResetExpiry);

  await sendPasswordResetEmail(
    user.email,
    user.name,
    `${publicUrl}/reset-password?token=${token}`,
    authConfig.passwordResetExpiry
  );
};

/**
 * Request password reset
 */
export const requestPasswordReset = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { email } = req.body;

  if (!email || typeof email !== 'string') {
    throw new ValidationError('Email is required');
  }

  // Says nothing about any account, so it is safe to report.
  if (!(await emailService.getStatus()).canSendEmails) {
    throw new ValidationError(
      'This install cannot send email. Ask an administrator to reset your password.'
    );
  }

  const { publicUrl } = (req.app.locals.runtime as Runtime).urls;

  res.json({
    success: true,
    message: 'If an account with that email exists, we have sent a password reset link.'
  });

  void mailResetLink(email, publicUrl).catch(error => {
    console.error('Password reset email failed:', error);
  });
});

const mailFreshVerification = async (email: string, publicUrl: string): Promise<void> => {
  const user = await authService.getUserByEmail(email);
  if (!user || user.email_verified) return;

  await mailVerificationLink(publicUrl, user.id, user.email, user.name);
};

/**
 * Send the verification link again. Answers the same whoever asks, and mails
 * after responding, so it says nothing about which addresses have accounts.
 */
export const resendVerification = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { email } = req.body;

  if (!email || typeof email !== 'string') {
    throw new ValidationError('Email is required');
  }

  if (!(await emailService.getStatus()).canSendEmails) {
    throw new ValidationError('This install cannot send email. Ask an administrator to verify your account.');
  }

  const { publicUrl } = (req.app.locals.runtime as Runtime).urls;

  res.json({
    success: true,
    message: 'If that address has an unverified account, we have sent it a new verification link.'
  });

  void mailFreshVerification(email, publicUrl).catch(error => {
    console.error('Verification email failed:', error);
  });
});

/**
 * Reset password with token
 */
export const resetPassword = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { token, password } = req.body;

  if (!token || !password) {
    throw new ValidationError('Token and password are required');
  }

  // Verify token using secure token service
  const userId = await tokenService.verifyPasswordResetToken(token);

  if (!userId) {
    throw new ValidationError('Invalid or expired reset token');
  }

  // Get user
  const user = await authService.getUserById(userId);
  if (!user) {
    throw new NotFoundError('User');
  }

  // Hash the new password
  const hashedPassword = await bcrypt.hash(password, authConfig.bcryptRounds);

  // Update user password using service (this also resets failed login attempts)
  await authService.updateUserPassword(user.id, hashedPassword);
  await authService.updateLoginAttempts(user.id, true); // Reset failed attempts

  await auditService.record({
    action: 'auth.password_reset',
    outcome: 'success',
    actorUserId: user.id,
    actorEmail: user.email,
    targetType: 'user',
    targetId: user.id,
    ipAddress: actorIp(req)
  });

  res.json({
    success: true,
    message: 'Password reset successfully'
  });
});

/**
 * Verify email with token
 */
export const verifyEmail = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { token } = req.body;

  if (!token) {
    throw new ValidationError('Token is required');
  }

  // Verify the token
  try {
    // Verify token using secure token service
    const userId = await tokenService.verifyEmailVerificationToken(token);

    if (!userId) {
      throw new ValidationError('Invalid or expired verification token');
    }

    const user = await authService.getUserById(userId);

    if (!user) {
      throw new NotFoundError('User');
    }

    if (user.email_verified) {
      res.json({
        success: true,
        message: 'Email already verified'
      });
      return;
    }

    // Update user as verified using service
    await authService.verifyUserEmail(user.id);

    res.json({
      success: true,
      message: 'Email verified successfully'
    });
  } catch {
    throw new ValidationError('Invalid or expired token');
  }
});

/**
 * Refresh JWT token
 */
export const refreshToken = asyncHandler(async (req: Request<object, RefreshTokenResponse, RefreshTokenRequest>, res: Response): Promise<void> => {
  const { token } = req.body;

  if (!token || typeof token !== 'string') {
    throw new ValidationError('Token is required');
  }

  let session;
  try {
    session = verifyRefreshToken(token);
  } catch {
    throw new AuthenticationError('Token refresh failed');
  }

  // Everything that revokes a session is checked here: removal, and a password
  // change or sign-out since the token was issued. A failed-login lockout does not: anyone
  // who knows the address can trigger one.
  const user = await authService.getUserById(session.userId);

  if (!user || isSessionRevoked(session.issuedAt, user)) {
    throw new AuthenticationError('Token refresh failed');
  }

  res.json({
    success: true,
    data: { user, token: generateToken(user) },
    message: 'Token refreshed successfully'
  });
});

/** Sign out: every token the account holds stops working. */
export const logout = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const user = req.user;

  if (!user) {
    throw new AuthenticationError('User not authenticated');
  }

  await authService.revokeSessions(user.id);
  await auditService.record({
    action: 'auth.logout',
    outcome: 'success',
    actorUserId: user.id,
    actorEmail: user.email,
    targetType: 'user',
    targetId: user.id,
    ipAddress: actorIp(req)
  });

  res.json({ success: true, message: 'Signed out' });
});

/**
 * Get current user profile
 */
export const getProfile = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  // User is attached to request by auth middleware
  const user = req.user;

  if (!user) {
    throw new AuthenticationError('User not authenticated');
  }

  res.json({
    success: true,
    data: user
  });
});

/**
 * Update user profile
 */
export const updateProfile = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const user = req.user;
  const { name } = req.body;

  if (!user) {
    throw new AuthenticationError('User not authenticated');
  }

  const email = normalizeEmail(req.body.email);
  if (email && !isValidEmail(email)) {
    throw new ValidationError('Invalid email address');
  }

  const updateData: { name?: string; email?: string; email_verified?: number } = {};
  
  if (name) updateData.name = name;
  let verifyNewAddress = false;
  if (email && email !== user.email) {
    if (!(await authService.isCurrentPassword(user.id, req.body.currentPassword))) {
      throw new ValidationError('Enter your current password to change your email address');
    }
    updateData.email = email;
    verifyNewAddress = await authService.isEmailVerificationRequired();
    if (verifyNewAddress) {
      // An unverified account cannot sign in, so without a link this is a lockout.
      if (!(await emailService.getStatus()).canSendEmails) {
        throw new ValidationError('A new address cannot be verified because email is not set up. Ask an administrator.');
      }
      updateData.email_verified = 0;
    }
  }

  if (Object.keys(updateData).length === 0) {
    throw new ValidationError('No fields to update');
  }

  // Update user profile using service
  await authService.updateUserProfile(user.id, updateData);
  if (verifyNewAddress) {
    await mailVerificationLink((req.app.locals.runtime as Runtime).urls.publicUrl, user.id, email, name || user.name);
  }

  // Get updated user data
  const updatedUser = await authService.getUserById(user.id);

  res.json({
    success: true,
    data: updatedUser,
    message: 'Profile updated successfully'
  });
});

/**
 * Change password
 */
export const changePassword = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const user = req.user;
  const { currentPassword, newPassword } = req.body;

  if (!user) {
    throw new AuthenticationError('User not authenticated');
  }

  if (!currentPassword || !newPassword) {
    throw new ValidationError('Current password and new password are required');
  }

  // Get user with password hash for verification
  const userForAuth = await authService.getUserForAuthentication(user.email);
  
  if (!userForAuth) {
    throw new AuthenticationError('User not found');
  }

  // Verify current password
  if (!userForAuth.password_hash) {
    throw new AuthenticationError('User authentication data is invalid');
  }
  const isValidPassword = await bcrypt.compare(currentPassword, userForAuth.password_hash);
  
  if (!isValidPassword) {
    throw new AuthenticationError('Current password is incorrect');
  }

  // Hash new password
  const hashedPassword = await bcrypt.hash(newPassword, authConfig.bcryptRounds);

  // Update password using service
  await authService.updateUserPassword(user.id, hashedPassword);

  await auditService.record({
    action: 'auth.password_change',
    outcome: 'success',
    actorUserId: user.id,
    actorEmail: user.email,
    targetType: 'user',
    targetId: user.id,
    ipAddress: actorIp(req)
  });

  res.json({
    success: true,
    data: { token: generateToken(user), refreshToken: generateRefreshToken(user) },
    message: 'Password changed successfully'
  });
});