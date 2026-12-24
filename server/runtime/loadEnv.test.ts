/**
 * The operator tools read the same .env as the server. Without it, a documented
 * restore failed, and a backup could be taken of the default, empty database.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadEnvFile } from './loadEnv.js';

const serverDir = join(dirname(fileURLToPath(import.meta.url)), '..');

describe('the project .env file', () => {
  let root: string | null = null;

  afterEach(() => {
    delete process.env.SLIMBOOKS_ENV_PROBE;
    if (root) rmSync(root, { recursive: true, force: true });
    root = null;
  });

  const install = (): string => {
    root = mkdtempSync(join(tmpdir(), 'slimbooks-env-'));
    writeFileSync(join(root, 'package.json'), '{}');
    writeFileSync(join(root, '.env'), 'SLIMBOOKS_ENV_PROBE=from-file\n');
    const cli = join(root, 'dist', 'server', 'cli');
    mkdirSync(cli, { recursive: true });
    return cli;
  };

  it('is found from a compiled tool', () => {
    loadEnvFile(install());

    expect(process.env.SLIMBOOKS_ENV_PROBE).toBe('from-file');
  });

  it('does not replace a variable that is already set', () => {
    const cli = install();
    process.env.SLIMBOOKS_ENV_PROBE = 'exported';

    loadEnvFile(cli);

    expect(process.env.SLIMBOOKS_ENV_PROBE).toBe('exported');
  });

  // Imports run in order, so it has to come before anything that reads the environment.
  it.each([...readdirSync(join(serverDir, 'cli')).filter(name => name.endsWith('.ts')).map(name => join('cli', name)), 'index.ts'])(
    'is loaded first by %s', file => {
      const first = readFileSync(join(serverDir, file), 'utf8').split('\n').find(line => line.startsWith('import '));

      expect(first).toMatch(/runtime\/loadEnv\.js';/);
    });
});
