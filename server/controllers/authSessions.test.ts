/**
 * Setup, login, refresh and email handling over real HTTP against a real,
 * freshly built SQLite database.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import bcrypt from 'bcryptjs';
import { request as httpRequest, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { initializeDatabase, db } from '../database/index.js';
import setupRoutes from '../routes/setupRoutes.js';
import { createAuthRoutes } from '../routes/authRoutes.js';
import type { Runtime } from '../runtime/types.js';
import { errorHandler, notFoundHandler } from '../middleware/index.js';
import { userService } from '../services/UserService.js';
import { settingsService } from '../services/SettingsService.js';

interface Body {
  value?: unknown;
  data: {
    token: string;
    refreshToken: string;
    name: string;
    email: string;
    user: { name: string; email: string };
  };
}

interface Fetched {
  status: number;
  body: Body;
}

const send = (method: string, path: string, payload?: unknown, token?: string): Promise<Fetched> =>
  new Promise((resolve, reject) => {
    const data = payload === undefined ? undefined : Buffer.from(JSON.stringify(payload));
    const headers: Record<string, string | number> = {};
    if (data) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = data.length;
    }
    if (token) headers.Authorization = `Bearer ${token}`;
    const req = httpRequest(`${origin}${path}`, { method, headers }, response => {
      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(Buffer.from(chunk as Buffer)));
      response.on('end', () =>
        resolve({ status: response.statusCode ?? 0, body: JSON.parse(Buffer.concat(chunks).toString() || '{}') })
      );
    });
    req.on('error', reject);
    req.end(data);
  });

let server: Server;
let origin: string;
let dataDir: string;

const password = 'correct horse battery staple';
const admin = { name: "Pat O'Brien & Sons", email: 'Ada.Admin@Example.com ', username: 'ada', password };

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'slimbooks-sessions-'));
  const dbFile = join(dataDir, 'test.db');

  await initializeDatabase({
    paths: { dataDir, dbFile },
    database: { driver: 'sqlite', file: dbFile, timeoutMs: 5000 }
  });

  await settingsService.saveSetting('security.require_email_verification', false);

  const app = express();
  app.use(express.json());
  app.use('/api/setup', setupRoutes);
  app.use('/api/auth', createAuthRoutes({ features: { signup: true } } as Runtime));
  app.use(notFoundHandler);
  app.use(errorHandler);

  await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  await db.disconnect();
  rmSync(dataDir, { recursive: true, force: true });
});

const setup = () => send('POST', '/api/setup', admin);
const login = (email: string, pass = password) => send('POST', '/api/auth/login', { email, password: pass });
const refresh = (token: string) => send('POST', '/api/auth/refresh-token', { token });

describe('setup', () => {
  it('advances the users counter so the next user can be created', async () => {
    expect((await setup()).status).toBe(201);

    await expect(userService.createUser({ name: 'Grace', email: 'grace@example.com' })).resolves.toBe(2);
  });

  it('stores the email normalised and the name unescaped', async () => {
    const res = await setup();

    expect(res.body.data.user.email).toBe('ada.admin@example.com');
    expect(res.body.data.user.name).toBe("Pat O'Brien & Sons");
  });

  it('returns a refresh token that refreshes', async () => {
    const res = await setup();

    expect((await refresh(res.body.data.refreshToken)).status).toBe(200);
  });
});

describe('email normalisation', () => {
  it('lets the setup admin log in however the address is typed', async () => {
    await setup();

    expect((await login('ADA.ADMIN@example.com')).status).toBe(200);
  });

  it('keeps gmail dots and tags on registration', async () => {
    await setup();
    await send('POST', '/api/auth/register', { name: 'J', email: 'John.Doe+books@Gmail.com', password });

    const row = await db.getOne<{ email: string }>('SELECT email FROM users WHERE id = 2');
    expect(row?.email).toBe('john.doe+books@gmail.com');
    expect((await login('john.doe+books@gmail.com')).status).toBe(200);
  });

  it('still logs in an account stored in the old dot-stripped gmail form', async () => {
    await userService.createUser({
      name: 'Legacy',
      email: 'johndoe@gmail.com',
      email_verified: true,
      password_hash: await bcrypt.hash(password, 4)
    });

    expect((await login('John.Doe+old@gmail.com')).status).toBe(200);
    expect((await login('john.doe@googlemail.com')).status).toBe(200);
  });

  it('normalises an address changed through the profile', async () => {
    const { body } = await setup();

    const res = await send('PUT', '/api/auth/profile', { email: 'New.Name@Example.com', currentPassword: password }, body.data.token);

    expect(res.body.data.email).toBe('new.name@example.com');
    expect((await login('New.Name@example.com')).status).toBe(200);
  });

  it('refuses a profile email that is not an address', async () => {
    const { body } = await setup();

    expect((await send('PUT', '/api/auth/profile', { email: 'nonsense' }, body.data.token)).status).toBe(400);
  });
});

describe('sessions', () => {
  it('issues a refresh token at login that yields a working access token', async () => {
    await setup();

    const res = await login('ada.admin@example.com');

    expect(res.body.data.refreshToken).toEqual(expect.any(String));
    const refreshed = await refresh(res.body.data.refreshToken);
    expect(refreshed.status).toBe(200);
    expect((await send('GET', '/api/auth/profile', undefined, refreshed.body.data.token)).status).toBe(200);
  });

  it('does not accept a refresh token as an access token, or the reverse', async () => {
    const { body } = await setup();

    expect(body.data.refreshToken).toEqual(expect.any(String));
    expect((await send('GET', '/api/auth/profile', undefined, body.data.refreshToken)).status).toBe(401);
    expect((await refresh(body.data.token)).status).toBe(401);
  });

  it('rejects a refresh token issued before the password changed', async () => {
    const { body } = await setup();
    await db.executeQuery('UPDATE users SET password_updated_at = ? WHERE id = 1', [Date.now() + 1]);

    expect((await refresh(body.data.refreshToken)).status).toBe(401);
  });

  it('keeps a live session while failed logins have locked the account', async () => {
    // Anyone who knows the address can trigger the lockout, so it must stop
    // password guessing without signing the owner out.
    const { body } = await setup();
    await db.executeQuery('UPDATE users SET account_locked_until = ? WHERE id = 1', [Date.now() + 60_000]);

    expect((await login('ada.admin@example.com')).status).toBe(401);
    expect((await refresh(body.data.refreshToken)).status).toBe(200);
    expect((await send('GET', '/api/auth/profile', undefined, body.data.token)).status).toBe(200);
  });

  it('allows a full set of attempts again once a lockout has expired', async () => {
    await setup();
    await db.executeQuery(
      'UPDATE users SET failed_login_attempts = 5, account_locked_until = ? WHERE id = 1',
      [Date.now() - 1000]
    );

    await login('ada.admin@example.com', 'wrong password here');

    expect((await login('ada.admin@example.com')).status).toBe(200);
  });

  it('rejects refresh for a soft-deleted or removed user', async () => {
    const { body } = await setup();
    expect((await refresh(body.data.refreshToken)).status).toBe(200);

    await db.executeQuery('UPDATE users SET deleted_at = ? WHERE id = 1', [Date.now()]);
    expect((await refresh(body.data.refreshToken)).status).toBe(401);

    await db.executeQuery('DELETE FROM users WHERE id = 1');
    expect((await refresh(body.data.refreshToken)).status).toBe(401);
  });
});
