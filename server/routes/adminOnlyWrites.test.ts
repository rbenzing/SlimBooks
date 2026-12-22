/**
 * Settings that change what every user and client sees are for admins: the
 * company details, its logo, the appearance and the PDF renderer.
 */
import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Request, Response, NextFunction } from 'express';
import type { Runtime } from '../runtime/types.js';
import type * as Auth from '../middleware/auth.js';

vi.mock('../middleware/auth.js', async importActual => ({
  ...await importActual<typeof Auth>(),
  requireAuth: (req: Request, _res: Response, next: NextFunction) => {
    req.user = { id: 2, role: 'user' } as NonNullable<Request['user']>;
    next();
  }
}));

const { createRoutes } = await import('./index.js');

const statusOf = async (method: string, path: string): Promise<number> => {
  const runtime = {
    features: { scheduler: true },
    switchedOff: new Set(),
    urls: { publicUrl: 'https://books.example.com', pdfAllowedHosts: [] }
  } as unknown as Runtime;

  const app = express();
  app.use(express.json());
  app.use(createRoutes(runtime));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));

  try {
    const { port } = server.address() as AddressInfo;
    return await new Promise((resolve, reject) => {
      const req = httpRequest(`http://127.0.0.1:${port}${path}`, { method }, response => {
        response.resume();
        resolve(response.statusCode ?? 0);
      });
      req.on('error', reject);
      req.end();
    });
  } finally {
    server.close();
  }
};

describe('a signed-in user who is not an admin', () => {
  it.each([
    ['POST', '/api/settings/company'],
    ['POST', '/api/settings/company/logo'],
    ['DELETE', '/api/settings/company/logo'],
    ['PUT', '/api/settings/appearance'],
    ['PUT', '/api/pdf/format'],
    ['POST', '/api/pdf/initialize']
  ])('is refused %s %s', async (method, path) => {
    expect(await statusOf(method, path)).toBe(403);
  });
});
