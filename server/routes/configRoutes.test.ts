/** The screens offer a database download only where one can work. */
import { describe, it, expect } from 'vitest';
import type { Request, Response } from 'express';
import { createConfigRoutes } from './configRoutes.js';
import type { Runtime } from '../runtime/types.js';
import { DatabaseStorage } from '../runtime/databaseStorage.js';
import { LocalDiskStorage } from '../runtime/storage.js';

const answer = (runtime: unknown): { databaseFiles: boolean; logosInDatabase: boolean } => {
  const router = createConfigRoutes(runtime as Runtime);
  const handler = (router.stack[0] as unknown as { route: { stack: Array<{ handle: (req: Request, res: Response) => void }> } })
    .route.stack[0]!.handle;
  let body = { databaseFiles: false, logosInDatabase: false };
  handler({} as Request, { json: (reply: typeof body) => { body = reply; } } as unknown as Response);
  return body;
};

const published = (driver: string, off: string[] = []): boolean => answer({
  urls: { publicUrl: 'https://books.example.com' },
  features: {},
  database: { driver },
  switchedOff: new Set(off)
}).databaseFiles;

describe('runtime configuration', () => {
  it('offers database files for SQLite', () => {
    expect(published('sqlite')).toBe(true);
  });

  // The screen warns that a database download leaves disk files behind.
  it('says whether logos are kept in the database', () => {
    const kept = (storage: unknown) => answer({ urls: {}, features: {}, database: { driver: 'sqlite' }, switchedOff: new Set(), storage })
      .logosInDatabase;

    expect(kept(new DatabaseStorage(() => { throw new Error('unused'); }))).toBe(true);
    expect(kept(new LocalDiskStorage('uploads'))).toBe(false);
  });

  it('does not offer them for MySQL, or with database administration off', () => {
    expect(published('mysql')).toBe(false);
    expect(published('sqlite', ['dbAdmin'])).toBe(false);
  });
});
