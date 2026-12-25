/** The screens offer a database download only where one can work. */
import { describe, it, expect } from 'vitest';
import type { Request, Response } from 'express';
import { createConfigRoutes } from './configRoutes.js';
import type { Runtime } from '../runtime/types.js';

const published = (driver: string, off: string[] = []): boolean => {
  const router = createConfigRoutes({
    urls: { publicUrl: 'https://books.example.com' },
    features: {},
    database: { driver },
    switchedOff: new Set(off)
  } as unknown as Runtime);
  const handler = (router.stack[0] as unknown as { route: { stack: Array<{ handle: (req: Request, res: Response) => void }> } })
    .route.stack[0]!.handle;
  let body = { databaseFiles: false };
  handler({} as Request, { json: (reply: typeof body) => { body = reply; } } as unknown as Response);
  return body.databaseFiles;
};

describe('runtime configuration', () => {
  it('offers database files for SQLite', () => {
    expect(published('sqlite')).toBe(true);
  });

  it('does not offer them for MySQL, or with database administration off', () => {
    expect(published('mysql')).toBe(false);
    expect(published('sqlite', ['dbAdmin'])).toBe(false);
  });
});
