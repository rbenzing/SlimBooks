// The service files under deploy/ cannot be booted by the suite, so what they
// say is put through the same resolver the server uses at startup.

import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { resolveRuntime } from './index.js';
import { findProjectRoot } from './paths.js';

const root = findProjectRoot(__dirname);
const read = (path: string): string => readFileSync(join(root, path), 'utf8').replace(/\r\n/g, '\n');

/** `NAME=value` lines, comments left out. */
const variables = (text: string): Record<string, string> =>
  Object.fromEntries(
    text.split('\n')
      .filter(line => /^[A-Z_]+=/.test(line))
      .map(line => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)])
  );

describe('the systemd files', () => {
  const unit = read('deploy/systemd/slimbooks.service');
  const env = variables(read('deploy/systemd/slimbooks.env.example'));

  it('configure a server behind a proxy that the runtime accepts', () => {
    const runtime = resolveRuntime(env, __dirname);

    expect(runtime.listener).toMatchObject({ tls: 'proxy', trustProxyHops: 1, host: '127.0.0.1' });
  });

  it('let the service write to the data and upload folders and nowhere else', () => {
    const writable = /^ReadWritePaths=(.*)$/m.exec(unit)?.[1]?.split(' ');
    const { paths } = resolveRuntime(env, __dirname);

    expect(writable?.map(path => resolve(path))).toEqual([paths.dataDir, paths.uploadsDir]);
  });

  it('run the built server as its own user, restarting it', () => {
    expect(unit).toContain('ExecStart=/usr/bin/node dist/server/index.js');
    expect(unit).toContain('EnvironmentFile=/etc/slimbooks/slimbooks.env');
    for (const line of ['User=slimbooks', 'Restart=always', 'NoNewPrivileges=yes', 'ProtectSystem=strict', 'PrivateTmp=yes']) {
      expect(unit).toMatch(new RegExp(`^${line}$`, 'm'));
    }
  });
});

describe('the IIS web.config', () => {
  const config = read('deploy/iis/web.config');
  const env = Object.fromEntries(
    [...config.matchAll(/<environmentVariable name="([A-Z_]+)" value="([^"]*)"/g)]
      .map(match => [match[1], match[2]])
  );

  it('listens only locally, on the port IIS hands over, behind one proxy', () => {
    expect(env.PORT).toBe('%HTTP_PLATFORM_PORT%');

    const runtime = resolveRuntime(
      { ...env, PORT: '12345', CLIENT_URL: 'https://books.example.com' }, __dirname
    );

    expect(runtime.listener).toMatchObject({ target: 12345, host: '127.0.0.1', tls: 'proxy', trustProxyHops: 1 });
  });

  // Without the header every visitor looks like 127.0.0.1 and shares one rate limit.
  it('replaces X-Forwarded-For with the address of the visitor', () => {
    expect(config).toContain('<set name="HTTP_X_FORWARDED_FOR" value="{REMOTE_ADDR}" />');
  });

  // Chrome is otherwise downloaded into the installing administrator's profile,
  // which the application pool cannot read, and PDF export quietly turns off.
  it('looks for the PDF browser where the documented install puts it', () => {
    const steps = read('documentation/operations/deployment.md').split('## Windows IIS')[1]!.split('\n## ')[0];

    expect(env.PUPPETEER_CACHE_DIR).toBeTruthy();
    expect(steps).toContain(`set PUPPETEER_CACHE_DIR=${env.PUPPETEER_CACHE_DIR}`);
  });
});

describe('the release tarball', () => {
  const command = /tar -czf [^\n]*\\\n((?:.*\\\n)*.*)/.exec(read('.github/workflows/release.yml'))?.[1] ?? '';
  const packaged = command.split(/[\s\\]+/).filter(Boolean);

  it('carries the licence, the service files and the secret generators', () => {
    expect(packaged).toEqual(expect.arrayContaining([
      'LICENSE',
      'deploy',
      'scripts/generate-secrets.sh',
      'scripts/generate-secrets.bat',
      'scripts/Generate-Secrets.ps1'
    ]));
  });

  // `dist` is built by the workflow; everything else has to be in the checkout.
  it('names only files that exist', () => {
    expect(packaged.filter(path => path !== 'dist' && !existsSync(join(root, path)))).toEqual([]);
  });
});
