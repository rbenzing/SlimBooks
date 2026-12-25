/** What a signed-out caller is told when the database cannot be reached. */

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Runtime } from '../runtime/types.js';

const failure = () => Promise.reject(new Error('connect ECONNREFUSED 10.0.0.5:3306'));

vi.mock('../services/SettingsService.js', () => ({ settingsService: { getSettingByKey: failure } }));
vi.mock('../services/DatabaseHealthService.js', () => ({ databaseHealthService: { checkDatabaseHealth: failure } }));

const { default: settingsRoutes } = await import('./settingsRoutes.js');
const { createHealthRoutes } = await import('./healthRoutes.js');

let server: Server;
let origin: string;

beforeAll(async () => {
  const app = express();
  app.use('/api/settings', settingsRoutes);
  app.use('/api/health', createHealthRoutes({ features: {}, listener: {} } as unknown as Runtime));
  await new Promise<void>(resolve => { server = app.listen(0, '127.0.0.1', resolve); });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => new Promise<void>(resolve => server.close(() => resolve())));

describe('a failure shown to anyone', () => {
  it.each(['/api/settings/currency', '/api/health', '/api/health/ready'])('says nothing about the database at %s', async path => {
    const response = await fetch(origin + path);

    expect(response.status).toBeGreaterThanOrEqual(500);
    expect(await response.text()).not.toMatch(/ECONNREFUSED|10\.0\.0\.5/);
  });
});
