/**
 * What ends a session, and what needs the current password, over real HTTP
 * against a freshly built SQLite database.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import { request as httpRequest, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { initializeDatabase, db } from '../database/index.js';
import setupRoutes from '../routes/setupRoutes.js';
import { setupCode } from '../utils/setupCode.util.js';
import userRoutes from '../routes/userRoutes.js';
import { createAuthRoutes } from '../routes/authRoutes.js';
import type { Runtime } from '../runtime/types.js';
import { errorHandler, notFoundHandler } from '../middleware/index.js';
import { settingsService } from '../services/SettingsService.js';

interface Fetched {
  status: number;
  data: { token: string; refreshToken: string };
}

const send = (method: string, path: string, payload?: unknown, token?: string): Promise<Fetched> =>
  new Promise((resolve, reject) => {
    const body = payload === undefined ? undefined : Buffer.from(JSON.stringify(payload));
    const headers: Record<string, string | number> = {};
    if (body) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = body.length;
    }
    if (token) headers.Authorization = `Bearer ${token}`;
    const req = httpRequest(`${origin}${path}`, { method, headers }, response => {
      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(Buffer.from(chunk as Buffer)));
      response.on('end', () => resolve({
        status: response.statusCode ?? 0,
        data: (JSON.parse(Buffer.concat(chunks).toString() || '{}') as { data: Fetched['data'] }).data
      }));
    });
    req.on('error', reject);
    req.end(body);
  });

let server: Server;
let origin: string;
let dataDir: string;

const password = 'Correct horse 9 battery!';
const newPassword = 'Another staple 7 entirely!';
const email = 'ada@example.com';

const setup = () => send('POST', '/api/setup', { name: 'Ada', email, username: 'ada', password, setupCode: setupCode() });
const profile = (token: string) => send('GET', '/api/auth/profile', undefined, token);
const refresh = (token: string) => send('POST', '/api/auth/refresh-token', { token });
/** Sessions are ordered against revocations by the millisecond. */
const tick = () => new Promise(resolve => setTimeout(resolve, 5));

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'slimbooks-revocation-'));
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
  app.use('/api/users', userRoutes);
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

describe('ending a session', () => {
  it('rejects an access token issued before the password changed', async () => {
    const { data: old } = await setup();
    await tick();

    const changed = await send('POST', '/api/auth/change-password',
      { currentPassword: password, newPassword, confirmPassword: newPassword }, old.token);

    expect(changed.status).toBe(200);
    expect((await profile(old.token)).status).toBe(401);
    expect((await profile(changed.data.token)).status).toBe(200);
    expect((await refresh(changed.data.refreshToken)).status).toBe(200);
  });

  it('signing out ends the access and refresh tokens, and a later sign-in works', async () => {
    const { data: old } = await setup();
    await tick();

    expect((await send('POST', '/api/auth/logout', {}, old.token)).status).toBe(200);
    expect((await profile(old.token)).status).toBe(401);
    expect((await refresh(old.refreshToken)).status).toBe(401);

    await tick();
    const again = await send('POST', '/api/auth/login', { email, password });
    expect((await profile(again.data.token)).status).toBe(200);
  });
});

describe('changes that need the current password', () => {
  const rename = (token: string, extra: object) =>
    send('PUT', '/api/auth/profile', { email: 'new@example.com', ...extra }, token);

  it('changing your own email through the profile', async () => {
    const { data } = await setup();

    expect((await rename(data.token, {})).status).toBe(400);
    expect((await rename(data.token, { currentPassword: 'wrong' })).status).toBe(400);
    expect((await rename(data.token, { currentPassword: password })).status).toBe(200);
  });

  it('changing your own email through user management', async () => {
    const { data } = await setup();
    const update = (extra: object) => send('PUT', '/api/users/1',
      { userData: { name: 'Ada', email: 'new@example.com' }, ...extra }, data.token);

    expect((await update({})).status).toBe(400);
    expect((await update({ currentPassword: password })).status).toBe(200);
  });

  it('does not ask for it when your email is unchanged', async () => {
    const { data } = await setup();

    const updated = await send('PUT', '/api/users/1', { userData: { name: 'Ada L', email } }, data.token);

    expect(updated.status).toBe(200);
  });

  it('resetting your own password, which then returns a new session', async () => {
    const { data: old } = await setup();
    await tick();
    const reset = (extra: object) =>
      send('POST', '/api/users/1/password', { newPassword, ...extra }, old.token);

    expect((await reset({})).status).toBe(400);
    const done = await reset({ currentPassword: password });

    expect(done.status).toBe(200);
    expect((await profile(done.data.token)).status).toBe(200);
    expect((await profile(old.token)).status).toBe(401);
  });
});

describe('an install with no accounts', () => {
  it('cannot be registered into, so setup still creates its administrator', async () => {
    const registered = await send('POST', '/api/auth/register', { name: 'Mal', email: 'mal@example.com', password });

    expect(registered.status).toBe(400);
    expect((await setup()).status).toBe(201);
  });
});
