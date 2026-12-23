/** What an admin is told about backups, over real HTTP. */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Runtime } from '../runtime/types.js';

let role = 'admin';
vi.mock('../middleware/auth.js', () => ({
  requireAuth: (_req: unknown, _res: unknown, next: () => void) => next(),
  requireAdmin: (_req: unknown, res: { status: (code: number) => { json: (body: unknown) => void } }, next: () => void) =>
    role === 'admin' ? next() : res.status(403).json({ success: false })
}));

const { createBackupRoutes } = await import('./backupRoutes.js');

let dataDir: string;
const servers: Server[] = [];

const serve = async (scheduler: boolean): Promise<string> => {
  const app = express();
  app.use('/api/backups', createBackupRoutes({ paths: { dataDir }, features: { scheduler } } as unknown as Runtime));
  const server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  servers.push(server);
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/backups/status`;
};

beforeAll(() => {
  vi.stubEnv('BACKUP_DIR', '');
  vi.stubEnv('BACKUP_ENABLED', '');
  dataDir = mkdtempSync(join(tmpdir(), 'slimbooks-status-'));
});

afterAll(() => {
  servers.forEach(server => server.close());
  vi.unstubAllEnvs();
  rmSync(dataDir, { recursive: true, force: true });
});

describe('GET /api/backups/status', () => {
  it('names the folder and when it was last written', async () => {
    const url = await serve(true);
    const { mkdirSync } = await import('node:fs');
    mkdirSync(join(dataDir, 'backups'), { recursive: true });
    writeFileSync(join(dataDir, 'backups', 'slimbooks-backup-x.json'), '{}');

    const { data } = await (await fetch(url)).json() as { data: Record<string, unknown> };

    expect(data).toMatchObject({ enabled: true, directory: join(dataDir, 'backups'), lastError: null, problem: null });
    expect(data.lastBackupAt).toBeGreaterThan(Date.now() - 60_000);
  });

  it('reports backups as off when this process runs no scheduler', async () => {
    const { data } = await (await fetch(await serve(false))).json() as { data: Record<string, unknown> };

    expect(data).toMatchObject({ enabled: false, problem: 'off' });
  });

  it('is for admins only', async () => {
    const url = await serve(true);
    role = 'user';

    expect((await fetch(url)).status).toBe(403);
    role = 'admin';
  });
});
