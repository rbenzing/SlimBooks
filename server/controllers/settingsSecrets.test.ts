/**
 * Credentials must not be readable through the generic settings endpoints,
 * and saving back what was read must not destroy them.
 */

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import { request as httpRequest, type Server } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import { initializeDatabase, db } from '../database/index.js';
import {
  getAllSettings,
  getSettingByKey,
  saveSetting,
  saveMultipleSettings,
  updateProjectSettings
} from './settingsController.js';
import { errorHandler } from '../middleware/index.js';
import { settingsService } from '../services/SettingsService.js';

interface Body {
  value: Record<string, unknown> | null;
  settings: Record<string, unknown>;
}

const send = (method: string, path: string, payload?: unknown): Promise<{ status: number; body: Body }> =>
  new Promise((resolve, reject) => {
    const data = payload === undefined ? undefined : Buffer.from(JSON.stringify(payload));
    const headers: Record<string, string | number> = data
      ? { 'Content-Type': 'application/json', 'Content-Length': data.length }
      : {};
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

const emailSettings = { smtp_host: 'mail.example.com', smtp_password: 'hunter2', nested: { Client_Secret: 'shh' } };

beforeEach(async () => {
  dataDir = mkdtempSync(join(tmpdir(), 'slimbooks-secrets-'));
  const dbFile = join(dataDir, 'test.db');
  await initializeDatabase({
    paths: { dataDir, dbFile },
    database: { driver: 'sqlite', file: dbFile, timeoutMs: 5000 }
  });

  const app = express();
  app.use(express.json());
  app.get('/settings', getAllSettings);
  app.get('/settings/:key', getSettingByKey);
  app.post('/settings', saveSetting);
  app.put('/settings', saveMultipleSettings);
  app.put('/project', updateProjectSettings);
  app.use(errorHandler);

  await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  await settingsService.saveSetting('email_settings', emailSettings, 'email');
  await settingsService.saveSetting('stripe.secret_key', 'sk_live_x', 'project');
});

afterEach(async () => {
  await new Promise<void>(resolve => server.close(() => resolve()));
  await db.disconnect();
  rmSync(dataDir, { recursive: true, force: true });
});

const stored = () => settingsService.getSettingByKey('email.email_settings');

describe('reading', () => {
  it('redacts secrets inside object values, one key or all of them', async () => {
    const one = await send('GET', '/settings/email.email_settings');
    const all = await send('GET', '/settings');

    for (const value of [one.body.value, all.body.settings['email.email_settings']]) {
      expect(value).toEqual({
        smtp_host: 'mail.example.com',
        smtp_password: '',
        smtp_password_set: true,
        nested: { Client_Secret: '', Client_Secret_set: true }
      });
    }
    expect(all.body.settings['stripe.secret_key']).toBeNull();
  });

  it('redacts a secret key asked for in any case', async () => {
    const res = await send('GET', '/settings/stripe.SECRET_KEY');

    expect(res.body.value).toBeNull();
  });

  it('refuses a key a lenient collation could match to a secret', async () => {
    expect((await send('GET', `/settings/${encodeURIComponent('stripe.secret_key ')}`)).status).toBe(400);
    expect((await send('GET', `/settings/${encodeURIComponent('stripe.secr\u00e9t_key')}`)).status).toBe(400);
  });
});

describe('saving back what was read', () => {
  it('keeps the stored secrets', async () => {
    const { body } = await send('GET', '/settings/email.email_settings');

    await send('POST', '/settings', {
      key: 'email_settings',
      value: { ...body.value, smtp_host: 'new.example.com' },
      category: 'email'
    });

    expect(await stored()).toEqual({ ...emailSettings, smtp_host: 'new.example.com' });
  });

  it('keeps them through the bulk endpoint, including a redacted top-level secret', async () => {
    const { body } = await send('GET', '/settings');

    await send('PUT', '/settings', {
      settings: Object.fromEntries(
        ['email.email_settings', 'stripe.secret_key'].map(key => [key, { value: body.settings[key] }])
      )
    });

    expect(await stored()).toEqual(emailSettings);
    expect(await settingsService.getSettingByKey('stripe.secret_key')).toBe('sk_live_x');
  });

  it('accepts a newly typed secret', async () => {
    await send('POST', '/settings', {
      key: 'email_settings',
      value: { ...emailSettings, smtp_password: 'correct' },
      category: 'email'
    });

    expect(await stored()).toMatchObject({ smtp_password: 'correct' });
  });
});

describe('partial project settings', () => {
  it('leaves sections and fields that were not sent alone', async () => {
    await settingsService.saveSetting('stripe.enabled', 'true', 'project');
    await settingsService.saveSetting('security.account_lockout_duration', '1800000', 'project');

    const res = await send('PUT', '/project', { settings: { security: { max_failed_login_attempts: 3 } } });

    expect(res.status).toBe(200);
    expect(await settingsService.getSettingByKey('stripe.enabled')).toBe(true);
    expect(await settingsService.getSettingByKey('security.account_lockout_duration')).toBe(1800000);
  });
});
