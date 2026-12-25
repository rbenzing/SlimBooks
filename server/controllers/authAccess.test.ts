/**
 * Who gets locked out, and what stops working when it should, over real HTTP.
 * SQLite always runs; MySQL runs too when TEST_MYSQL_URL is set.
 */

import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import express from 'express';
import bcrypt from 'bcryptjs';
import { request as httpRequest, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { initializeDatabase, closeDatabase } from '../database/index.js';
import { scratchSettingsFrom, ensureScratchDatabase } from '../database/mysqlScratch.test-helper.js';
import { databaseService } from '../core/DatabaseService.js';
import setupRoutes from '../routes/setupRoutes.js';
import settingsRoutes from '../routes/settingsRoutes.js';
import { createAuthRoutes } from '../routes/authRoutes.js';
import type { Runtime } from '../runtime/types.js';
import { errorHandler, notFoundHandler } from '../middleware/index.js';
import { userService } from '../services/UserService.js';
import { tokenService } from '../services/TokenService.js';
import { settingsService } from '../services/SettingsService.js';
import { setupCode } from '../utils/setupCode.util.js';

interface Reply {
  status: number;
  body: { error?: string; data?: { token: string; refreshToken: string } };
}

const mysqlUrl = process.env.TEST_MYSQL_URL;
const backends = mysqlUrl ? ['sqlite', 'mysql'] : ['sqlite'];

const password = 'correct horse battery staple';
const email = 'ada@example.com';
const HOME = '203.0.113.10';
const ELSEWHERE = '198.51.100.20';

describe.each(backends)('access on %s', backend => {
  let server: Server;
  let origin: string;
  let dataDir: string;

  const send = (
    method: string, path: string, payload?: unknown, options: { token?: string; ip?: string } = {}
  ): Promise<Reply> =>
    new Promise((resolve, reject) => {
      const data = payload === undefined ? undefined : Buffer.from(JSON.stringify(payload));
      const headers: Record<string, string | number> = { 'X-Forwarded-For': options.ip ?? HOME };
      if (data) {
        headers['Content-Type'] = 'application/json';
        headers['Content-Length'] = data.length;
      }
      if (options.token) headers.Authorization = `Bearer ${options.token}`;
      const req = httpRequest(`${origin}${path}`, { method, headers }, response => {
        const chunks: Buffer[] = [];
        response.on('data', chunk => chunks.push(Buffer.from(chunk as Buffer)));
        response.on('end', () => resolve({
          status: response.statusCode ?? 0,
          body: JSON.parse(Buffer.concat(chunks).toString() || '{}') as Reply['body']
        }));
      });
      req.on('error', reject);
      req.end(data);
    });

  const login = (address: string, pass = password, ip = HOME) =>
    send('POST', '/api/auth/login', { email: address, password: pass }, { ip });

  const fail = async (address: string, times: number, ip = HOME) => {
    for (let attempt = 0; attempt < times; attempt++) await login(address, 'wrong password here', ip);
  };

  const session = async () => (await login(email)).body.data!;

  beforeAll(async () => {
    dataDir = mkdtempSync(join(tmpdir(), 'slimbooks-access-'));
    if (backend === 'mysql') {
      const settings = scratchSettingsFrom(mysqlUrl!, 'authaccess');
      await ensureScratchDatabase(settings);
      await initializeDatabase({ paths: { dataDir, dbFile: join(dataDir, 'unused.db') }, database: settings });
    } else {
      const dbFile = join(dataDir, 'test.db');
      await initializeDatabase({ paths: { dataDir, dbFile }, database: { driver: 'sqlite', file: dbFile, timeoutMs: 5000 } });
    }
  }, 120_000);

  beforeEach(async () => {
    for (const table of ['login_attempts', 'password_reset_tokens', 'users', 'counters', 'settings', 'audit_log']) {
      await databaseService.executeQuery(`DELETE FROM ${table}`);
    }
    await settingsService.saveSetting('security.require_email_verification', false);
    // Below the per-address request limit, so it is this lock that is under test.
    await settingsService.saveSetting('security.max_failed_login_attempts', 3);
    await userService.createUser({
      name: 'Ada', email, role: 'admin', email_verified: true, password_hash: await bcrypt.hash(password, 4)
    });

    // Fresh limiters for every test.
    const app = express();
    app.set('trust proxy', true);
    app.use(express.json());
    app.use('/api/setup', setupRoutes);
    app.use('/api/settings', settingsRoutes);
    app.use('/api/auth', createAuthRoutes({ features: { signup: true } } as Runtime));
    app.use(notFoundHandler);
    app.use(errorHandler);
    await new Promise<void>(resolve => { server?.close(); server = app.listen(0, '127.0.0.1', resolve); });
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  }, 60_000);

  afterAll(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await closeDatabase();
    rmSync(dataDir, { recursive: true, force: true });
  }, 60_000);

  describe('failed sign-ins', () => {
    it('block that account from that address only', async () => {
      await fail(email, 3);

      expect((await login(email)).status).toBe(401);
      expect((await login(email, password, ELSEWHERE)).status).toBe(200);
    });

    it('answer the same for an address with no account', async () => {
      await fail(email, 3);
      await fail('nobody@example.com', 3, ELSEWHERE);

      const real = await login(email);
      const unknown = await login('nobody@example.com', password, ELSEWHERE);

      expect(real.body.error).toMatch(/too many failed/i);
      expect([unknown.status, unknown.body.error]).toEqual([real.status, real.body.error]);
    });

    it('stop counting once the lock has run out', async () => {
      await fail(email, 3);
      await databaseService.executeQuery('UPDATE login_attempts SET locked_until = ?, updated_at = ?', [1, 1]);
      await fail(email, 1, HOME);

      expect((await login(email)).status).toBe(200);
    });

    it('show the account as locked until it is unlocked', async () => {
      await fail(email, 3);
      const [locked] = await userService.getAllUsers();
      expect(Number(locked?.account_locked_until)).toBeGreaterThan(Date.now());

      await userService.unlockUser(locked!.id);

      expect((await userService.getAllUsers())[0]?.account_locked_until).toBeNull();
      expect((await login(email)).status).toBe(200);
    });

    it('are forgiven by a password reset', async () => {
      await fail(email, 3);
      const user = await userService.getUserByEmail(email);
      const token = await tokenService.createPasswordResetToken(user!.id, 60_000);

      await send('POST', '/api/auth/reset-password', { token, password: 'another long passphrase' }, { ip: ELSEWHERE });

      expect((await login(email, 'another long passphrase')).status).toBe(200);
    });

    it('do not stop a signed-in browser renewing its session', async () => {
      const { refreshToken } = await session();
      await fail('a@example.com', 3);
      await fail('b@example.com', 3);

      expect((await login(email)).status).toBe(429);
      expect((await send('POST', '/api/auth/refresh-token', { token: refreshToken })).status).toBe(200);
    });
  });

  describe('a password reset link', () => {
    const link = async () => {
      const user = await userService.getUserByEmail(email);
      return tokenService.createPasswordResetToken(user!.id, 60_000);
    };
    const use = (token: string) =>
      send('POST', '/api/auth/reset-password', { token, password: 'attacker chosen words' });

    it('dies when the password is changed', async () => {
      const { token: access } = await session();
      const token = await link();

      await send('POST', '/api/auth/change-password',
        { currentPassword: password, newPassword: 'another long passphrase' }, { token: access });

      expect((await use(token)).status).toBe(400);
    });

    it('dies when the address is changed', async () => {
      const token = await link();
      const user = await userService.getUserByEmail(email);

      await userService.updateUser(user!.id, { email: 'new@example.com' });

      expect((await use(token)).status).toBe(400);
    });
  });

  it('keeps company details from anyone not signed in', async () => {
    expect((await send('GET', '/api/settings/company')).status).toBe(401);
    expect((await send('GET', '/api/settings/company', undefined, { token: (await session()).token })).status).toBe(200);
  });

  describe('first run', () => {
    const create = (code?: string) => send('POST', '/api/setup',
      { name: 'Grace', email: 'grace@example.com', username: 'grace', password, setupCode: code });

    beforeEach(async () => {
      await databaseService.executeQuery('DELETE FROM users');
    });

    it('refuses to make an administrator without the code from the server log', async () => {
      expect((await create()).status).toBe(403);
      expect((await create('0000-0000-0000')).status).toBe(403);
      expect(await databaseService.getOne('SELECT id FROM users')).toBeNull();
    });

    it('does not count a rejected password against the code', async () => {
      for (let attempt = 0; attempt < 6; attempt++) {
        const refused = await send('POST', '/api/setup',
          { name: 'Grace', email: 'grace@example.com', username: 'grace', password: 'short', setupCode: setupCode() });
        expect(refused.status).toBe(400);
      }
      expect((await create(setupCode())).status).toBe(201);
    });

    it('accepts the code however it is typed', async () => {
      expect((await create(` ${setupCode().replace(/-/g, '').toLowerCase()} `)).status).toBe(201);
    });
  });
});
