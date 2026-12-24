// Auth Service - Domain-specific service for authentication operations
// Handles all user authentication business logic and database operations

import bcrypt from 'bcryptjs';
import { databaseService } from '../core/DatabaseService.js';
import { settingsService } from './SettingsService.js';
import { type User, type UserPublic } from '../types/index.js';
import { utcNow, utcTimestamp } from '../utils/utcTime.util.js';
import { legacyEmailForm, normalizeEmail } from '../utils/emailAddress.util.js';

/**
 * Authentication Service
 * Manages user authentication, login attempts, and account security
 */
export class AuthService {
  /**
   * Get user by email
   */
  async getUserByEmail(email: string): Promise<User | null> {
    if (!email || typeof email !== 'string') {
      throw new Error('Valid email is required');
    }
    return this.findByEmail('SELECT * FROM users WHERE email = ? AND deleted_at IS NULL', email);
  }

  /**
   * The account an address belongs to, trying it as given, normalised, and in
   * the form older accounts were stored in.
   */
  private async findByEmail(query: string, email: string): Promise<User | null> {
    const spellings = new Set([email, normalizeEmail(email), await legacyEmailForm(email)]);

    for (const spelling of spellings) {
      const user = await databaseService.getOne<User>(query, [spelling]);
      if (user) return user;
    }

    return null;
  }

  /**
   * Get user by ID
   */
  async getUserById(userId: number): Promise<UserPublic | null> {
    if (!userId || typeof userId !== 'number') {
      throw new Error('Valid user ID is required');
    }
    return databaseService.getOne<UserPublic>(
      `SELECT id, name, email, username, role, email_verified, password_updated_at,
              sessions_revoked_at
       FROM users WHERE id = ? AND deleted_at IS NULL`,
      [userId]
    );
  }

  /**
   * Create new user
   */
  async createUser(userData: {
    name: string;
    email: string;
    username?: string;
    password_hash: string;
    role?: 'user' | 'admin';
    email_verified?: number;
  }): Promise<number> {
    const { name, username, password_hash, role = 'user', email_verified = 0 } = userData;
    const email = normalizeEmail(userData.email);
    
    if (!name || !email || !password_hash) {
      throw new Error('Name, email, and password hash are required');
    }

    // Check if user already exists
    if (await databaseService.exists('users', 'email', email)) {
      throw new Error('User with this email already exists');
    }

    // Get next user ID from counter
    const nextId = await databaseService.getNextSequence('users');

    // Create user
    const now = utcNow();
    await databaseService.executeQuery(`
      INSERT INTO users (
        id, name, email, username, password_hash, role, email_verified,
        failed_login_attempts, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [nextId, name, email, username || email, password_hash, role, email_verified, 0, now, now]);

    return nextId;
  }

  /** Whether this address is barred from trying this account for now. */
  async isSignInLocked(email: string, ip: string): Promise<boolean> {
    const row = await databaseService.getOne<{ locked_until: number | null }>(
      'SELECT locked_until FROM login_attempts WHERE email = ? AND ip = ?',
      [normalizeEmail(email), ip]
    );
    return Number(row?.locked_until ?? 0) > Date.now();
  }

  async recordFailedSignIn(email: string, ip: string): Promise<void> {
    const max = await settingsService.getSecuritySetting('max_failed_login_attempts') as number;
    const duration = await settingsService.getSecuritySetting('account_lockout_duration') as number;
    const now = Date.now();
    const key = [normalizeEmail(email), ip];

    // A count nothing has added to for a whole lockout starts again.
    await databaseService.executeQuery(
      'DELETE FROM login_attempts WHERE updated_at < ? AND (locked_until IS NULL OR locked_until < ?)',
      [now - duration, now]
    );
    await databaseService.executeQuery(
      databaseService.dialect.insertIgnore('login_attempts', ['email', 'ip', 'failures', 'updated_at']),
      [...key, 0, now]
    );
    // Added to in the database, so simultaneous guesses all count.
    await databaseService.executeQuery(
      'UPDATE login_attempts SET failures = failures + 1, updated_at = ? WHERE email = ? AND ip = ?',
      [now, ...key]
    );
    await databaseService.executeQuery(
      'UPDATE login_attempts SET locked_until = ? WHERE email = ? AND ip = ? AND failures >= ?',
      [utcTimestamp(new Date(now + duration)), ...key, max]
    );
  }

  /** Forget an account's failed sign-ins, from every address. */
  async clearFailedSignIns(email: string): Promise<void> {
    await databaseService.executeQuery('DELETE FROM login_attempts WHERE email = ?', [normalizeEmail(email)]);
  }

  async recordSignIn(userId: number, email: string, ip: string): Promise<void> {
    await databaseService.executeQuery(
      'DELETE FROM login_attempts WHERE email = ? AND ip = ?',
      [normalizeEmail(email), ip]
    );
    const now = databaseService.dialect.now();
    await databaseService.executeQuery(
      `UPDATE users SET last_login = ${now}, updated_at = ${now} WHERE id = ?`,
      [userId]
    );
  }

  /**
   * End what an account's password or address change should end: reset links
   * already sent out, and the failed sign-ins held against it.
   */
  async forgetRecoveryState(userId: number): Promise<void> {
    await databaseService.executeQuery(
      'DELETE FROM password_reset_tokens WHERE user_id = ? AND used_at IS NULL',
      [userId]
    );
    const user = await databaseService.getOne<{ email: string }>('SELECT email FROM users WHERE id = ?', [userId]);
    if (user) await this.clearFailedSignIns(user.email);
  }

  /**
   * Check if email verification is required
   */
  async isEmailVerificationRequired(): Promise<boolean> {
    return await settingsService.getSecuritySetting('require_email_verification') as boolean;
  }

  /**
   * Verify user email
   */
  async verifyUserEmail(userId: number): Promise<boolean> {
    if (!userId || typeof userId !== 'number') {
      throw new Error('Valid user ID is required');
    }

    const changes = databaseService.updateRecord('users', userId, { 
      email_verified: 1,
      email_verified_at: utcNow()
    });
    return changes;
  }

  /**
   * Update user password
   */
  async updateUserPassword(userId: number, passwordHash: string): Promise<boolean> {
    if (!userId || typeof userId !== 'number') {
      throw new Error('Valid user ID is required');
    }
    
    if (!passwordHash || typeof passwordHash !== 'string') {
      throw new Error('Valid password hash is required');
    }

    const changed = await databaseService.updateRecord('users', userId, {
      password_hash: passwordHash,
      password_updated_at: utcNow()
    });
    await this.forgetRecoveryState(userId);
    return changed;
  }

  /** End every session the account has open, on every device. */
  async revokeSessions(userId: number): Promise<void> {
    await databaseService.updateRecord('users', userId, { sessions_revoked_at: utcNow() });
  }

  async isCurrentPassword(userId: number, candidate: unknown): Promise<boolean> {
    if (typeof candidate !== 'string' || candidate.length === 0) return false;

    const row = await databaseService.getOne<{ password_hash: string | null }>(
      'SELECT password_hash FROM users WHERE id = ? AND deleted_at IS NULL',
      [userId]
    );
    return Boolean(row?.password_hash) && bcrypt.compare(candidate, row!.password_hash!);
  }

  async hasAccounts(): Promise<boolean> {
    const row = await databaseService.getOne<{ count: number }>('SELECT COUNT(*) as count FROM users');
    return Number(row?.count ?? 0) > 0;
  }

  /**
   * Get user with security info (for authentication)
   */
  async getUserForAuthentication(email: string): Promise<User | null> {
    if (!email || typeof email !== 'string') {
      throw new Error('Valid email is required');
    }

    return this.findByEmail(`
      SELECT id, name, email, username, password_hash, role, email_verified, last_login
      FROM users WHERE email = ? AND deleted_at IS NULL
    `, email);
  }

  /**
   * Update user profile
   */
  async updateUserProfile(userId: number, profileData: {
    name?: string;
    username?: string;
    email?: string;
    email_verified?: number;
  }): Promise<boolean> {
    if (!userId || typeof userId !== 'number') {
      throw new Error('Valid user ID is required');
    }

    const allowedFields = ['name', 'username', 'email', 'email_verified'];
    const updateData: Record<string, unknown> = {};
    
    // Filter to only allowed fields
    for (const field of allowedFields) {
      if (profileData[field as keyof typeof profileData] !== undefined) {
        updateData[field] = profileData[field as keyof typeof profileData];
      }
    }

    if (Object.keys(updateData).length === 0) {
      throw new Error('No valid fields to update');
    }

    // Check email uniqueness if email is being updated
    if (updateData.email) {
      updateData.email = normalizeEmail(updateData.email);
      const existingUser = await databaseService.getOne<{id: number}>(
        'SELECT id FROM users WHERE email = ? AND id != ?',
        [updateData.email, userId]
      );
      if (existingUser) {
        throw new Error('Email is already in use');
      }
    }

    if (updateData.email) await this.forgetRecoveryState(userId);
    return databaseService.updateRecord('users', userId, updateData);
  }

  /**
   * Delete user (admin only)
   */
  async deleteUser(userId: number): Promise<boolean> {
    if (!userId || typeof userId !== 'number') {
      throw new Error('Valid user ID is required');
    }

    // Don't allow deletion of the last admin
    const adminCount = await databaseService.getOne<{count: number}>(
      "SELECT COUNT(*) as count FROM users WHERE role = 'admin'"
    );
    const userToDelete = await databaseService.getOne<UserPublic>('SELECT * FROM users WHERE id = ?', [userId]);
    
    if (userToDelete?.role === 'admin' && (adminCount?.count || 0) <= 1) {
      throw new Error('Cannot delete the last administrator');
    }

    const changes = databaseService.deleteById('users', userId);
    return changes;
  }

  /**
   * Get user by username
   */
  async getUserByUsername(username: string): Promise<User | null> {
    if (!username || typeof username !== 'string') {
      throw new Error('Valid username is required');
    }
    return databaseService.getOne<User>('SELECT * FROM users WHERE username = ?', [username]);
  }

  /**
   * Check if user exists by ID
   */
  async userExists(userId: number): Promise<boolean> {
    if (!userId || typeof userId !== 'number') {
      return false;
    }
    return databaseService.exists('users', 'id', userId);
  }

  /**
   * Check if email exists
   */
  async emailExists(email: string, excludeUserId?: number): Promise<boolean> {
    if (!email || typeof email !== 'string') {
      return false;
    }

    if (excludeUserId) {
      const user = await databaseService.getOne<{id: number}>(
        'SELECT id FROM users WHERE email = ? AND id != ?',
        [normalizeEmail(email), excludeUserId]
      );
      return !!user;
    }

    return databaseService.exists('users', 'email', normalizeEmail(email));
  }
}

// Export singleton instance
export const authService = new AuthService();
