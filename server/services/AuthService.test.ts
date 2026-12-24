/**
 * AuthService tests.
 *
 * This is the account-security surface: account creation, password and profile
 * updates, and the guard that stops the last administrator being deleted. The
 * sign-in lock is pinned against a real database in authAccess.test.ts.
 */

import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createDatabaseMock, insertColumnsOf, flattenSql } from './databaseMock.test-helper.js';

const db = createDatabaseMock();
vi.mock('../core/DatabaseService.js', () => ({ databaseService: db }));

const getSecuritySetting = vi.fn();
vi.mock('./SettingsService.js', () => ({ settingsService: { getSecuritySetting } }));

const { authService } = await import('./AuthService.js');

const securitySettings: Record<string, unknown> = {
  max_failed_login_attempts: 5,
  account_lockout_duration: 1_800_000,
  require_email_verification: false
};

beforeEach(() => {
  db.reset();
  getSecuritySetting.mockImplementation(async (name: string) => securitySettings[name]);
});

describe('createUser', () => {
  const newUser = { name: 'Ada', email: 'ada@example.com', password_hash: 'hashed' };

  it('writes the columns an account needs to log in', async () => {
    await authService.createUser(newUser);

    const columns = insertColumnsOf(db.queries[0].sql);
    for (const column of [
      'id', 'name', 'email', 'username', 'password_hash', 'role',
      'email_verified', 'failed_login_attempts', 'created_at', 'updated_at'
    ]) {
      expect(columns).toContain(column);
    }
    expect(db.queries[0].params).toHaveLength(columns.length);
  });

  it('starts the account unverified with a clean attempt counter', async () => {
    await authService.createUser(newUser);

    const columns = insertColumnsOf(db.queries[0].sql);
    const { params } = db.queries[0];
    expect(params[columns.indexOf('role')]).toBe('user');
    expect(params[columns.indexOf('email_verified')]).toBe(0);
    expect(params[columns.indexOf('failed_login_attempts')]).toBe(0);
  });

  it('refuses to create an account with no password hash', async () => {
    // A blank hash would make every password comparison fail open-ended.
    await expect(
      authService.createUser({ ...newUser, password_hash: '' })
    ).rejects.toThrow(/required/i);
    expect(db.queries).toHaveLength(0);
  });

  it('refuses a duplicate email', async () => {
    db.exists.mockReturnValue(true);

    await expect(authService.createUser(newUser)).rejects.toThrow(/already exists/i);
    expect(db.queries).toHaveLength(0);
  });
});

describe('password and profile updates', () => {
  it('stamps the change time alongside a new password hash', async () => {
    await authService.updateUserPassword(1, 'new-hash');

    const [, , updateData] = db.updateRecord.mock.calls[0];
    expect(updateData).toMatchObject({ password_hash: 'new-hash' });
    expect(updateData.password_updated_at).toBeTruthy();
  });

  it('refuses to set an empty password hash', async () => {
    await expect(authService.updateUserPassword(1, '')).rejects.toThrow(/password hash/i);
    expect(db.updateRecord).not.toHaveBeenCalled();
  });

  it('stamps the verification time when verifying an email', async () => {
    await authService.verifyUserEmail(1);

    const [, , updateData] = db.updateRecord.mock.calls[0];
    expect(updateData).toMatchObject({ email_verified: 1 });
    expect(updateData.email_verified_at).toBeTruthy();
  });

  it('writes only whitelisted profile fields', async () => {
    await authService.updateUserProfile(1, { name: 'Ada L.', role: 'admin' } as never);

    const [, , updateData] = db.updateRecord.mock.calls[0];
    expect(updateData).toEqual({ name: 'Ada L.' });
  });

  it('will not let a profile update escalate a role', async () => {
    // `role` outside the whitelist is the difference between a profile edit and
    // a privilege escalation.
    await expect(
      authService.updateUserProfile(1, { role: 'admin' } as never)
    ).rejects.toThrow(/no valid fields/i);
    expect(db.updateRecord).not.toHaveBeenCalled();
  });

  it('rejects an email already in use by someone else', async () => {
    db.getOne.mockReturnValue({ id: 2 });

    await expect(authService.updateUserProfile(1, { email: 'taken@example.com' }))
      .rejects.toThrow(/already in use/i);
  });

  it('excludes the user themselves from the email check', async () => {
    db.getOne.mockReturnValue(undefined);

    await authService.updateUserProfile(1, { email: 'ada@example.com' });

    expect(db.getOne.mock.calls[0][1]).toEqual(['ada@example.com', 1]);
  });

  it('rejects an invalid id', async () => {
    await expect(authService.updateUserPassword(0, 'h')).rejects.toThrow(/id/i);
    await expect(authService.verifyUserEmail(0)).rejects.toThrow(/id/i);
    await expect(authService.updateUserProfile(0, { name: 'x' })).rejects.toThrow(/id/i);
  });
});

describe('deleteUser', () => {
  it('will not delete the last administrator', async () => {
    db.getOne.mockImplementation((sql: string) =>
      /COUNT/.test(sql) ? { count: 1 } : { id: 1, role: 'admin' }
    );

    await expect(authService.deleteUser(1)).rejects.toThrow(/last administrator/i);
    expect(db.deleteById).not.toHaveBeenCalled();
  });

  it('deletes an administrator while another remains', async () => {
    db.getOne.mockImplementation((sql: string) =>
      /COUNT/.test(sql) ? { count: 3 } : { id: 1, role: 'admin' }
    );

    await expect(authService.deleteUser(1)).resolves.toBe(true);
  });

  it('rejects an invalid id', async () => {
    await expect(authService.deleteUser(0)).rejects.toThrow(/id/i);
  });
});

describe('authentication lookups', () => {
  it('selects the password hash only for the authentication query', async () => {
    db.getOne.mockReturnValue({ id: 1 });

    await authService.getUserForAuthentication('ada@example.com');
    expect(flattenSql(db.getOne.mock.calls[0][0] as string)).toMatch(/password_hash/);

    db.reset();
    db.getOne.mockReturnValue({ id: 1 });
    await authService.getUserById(1);
    expect(flattenSql(db.getOne.mock.calls[0][0] as string)).not.toMatch(/password_hash/);
  });

  it('reads the email-verification requirement from settings', async () => {
    securitySettings.require_email_verification = true;

    await expect(authService.isEmailVerificationRequired()).resolves.toBe(true);
    securitySettings.require_email_verification = false;
  });

  it('rejects a blank email or username', async () => {
    await expect(authService.getUserByEmail('')).rejects.toThrow(/email/i);
    await expect(authService.getUserForAuthentication('')).rejects.toThrow(/email/i);
    await expect(authService.getUserByUsername('')).rejects.toThrow(/username/i);
  });

  it('answers false for an invalid id or blank email rather than querying', async () => {
    await expect(authService.userExists(0)).resolves.toBe(false);
    await expect(authService.emailExists('')).resolves.toBe(false);
    expect(db.exists).not.toHaveBeenCalled();
  });

});
