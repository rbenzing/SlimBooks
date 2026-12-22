/**
 * ADR-0003: `off` never mounts the routes. Only signup and the scheduler used
 * to honour it, so `FEATURE_DB_ADMIN=off` left the database download mounted.
 *
 * A mounted route answers 401 without a token; an unmounted one answers 404.
 */
import { describe, it, expect } from 'vitest';
import express from 'express';
import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRoutes } from './index.js';
import type { FeatureName, Runtime } from '../runtime/types.js';

/** The shared test setup stubs `fetch`, so this speaks HTTP directly. */
const send = (url: string, method: string, body = ''): Promise<{ status: number; text: string }> =>
  new Promise((resolve, reject) => {
    const req = httpRequest(url, {
      method,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, response => {
      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(chunk as Buffer));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end(body);
  });

const statusOf = async (off: FeatureName[], method: string, path: string): Promise<number> => {
  const runtime = {
    features: { signup: true, scheduler: true },
    switchedOff: new Set(off),
    urls: { publicUrl: 'https://books.example.com', pdfAllowedHosts: [] }
  } as unknown as Runtime;

  const app = express();
  app.locals.runtime = runtime;
  app.use(createRoutes(runtime));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));

  try {
    const { port } = server.address() as AddressInfo;
    return (await send(`http://127.0.0.1:${port}${path}`, method)).status;
  } finally {
    server.close();
  }
};

describe('feature toggles set to off', () => {
  it.each<[FeatureName, string, string]>([
    ['dbAdmin', 'GET', '/api/db/export'],
    ['email', 'GET', '/api/email/status'],
    ['stripe', 'GET', '/api/stripe/status'],
    ['pdf', 'GET', '/api/pdf/status'],
    ['uploads', 'DELETE', '/api/settings/company/logo']
  ])('%s: %s %s is mounted until switched off', async (feature, method, path) => {
    expect(await statusOf([], method, path)).toBe(401);
    expect(await statusOf([feature], method, path)).toBe(404);
  });
});
