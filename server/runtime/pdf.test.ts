/**
 * PDF provider tests.
 *
 * puppeteer was a runtime dependency imported at module scope, so every PaaS
 * deploy downloaded ~300MB of Chromium and any host without it could not even
 * load the module. Availability must be a question the runtime can ask without
 * the answer being fatal.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { existsSync } from 'node:fs';
import { createPdfProvider, isChromiumAvailable } from './pdf.js';

beforeEach(() => {
  vi.resetModules();
});

describe('isChromiumAvailable', () => {
  it('reports availability without throwing when puppeteer is absent', async () => {
    await expect(isChromiumAvailable(async () => { throw new Error('not installed'); }))
      .resolves.toBe(false);
  });

  it('reports available when the browser starts, and closes it again', async () => {
    const close = vi.fn(async () => undefined);
    const loader = async () => ({
      executablePath: async () => process.execPath,
      launch: async () => ({ close, newPage: vi.fn() })
    });

    await expect(isChromiumAvailable(loader)).resolves.toBe(true);
    expect(close).toHaveBeenCalled();
  });

  it('reports unavailable, and says why, when the browser is there but cannot start', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const loader = async () => ({
      executablePath: async () => process.execPath,
      launch: async () => { throw new Error('libnss3.so: cannot open shared object file'); }
    });

    await expect(isChromiumAvailable(loader)).resolves.toBe(false);
    expect(warn.mock.calls.flat().join(' ')).toContain('libnss3.so');
    warn.mockRestore();
  });

  it('reports unavailable when the module loads but resolves no executable', async () => {
    const loader = async () => ({ executablePath: async () => '' });

    await expect(isChromiumAvailable(loader)).resolves.toBe(false);
  });

  it('reports unavailable when the browser was never downloaded', async () => {
    const loader = async () => ({ executablePath: async () => '/nowhere/chrome' });

    await expect(isChromiumAvailable(loader)).resolves.toBe(false);
  });

  it('answers for the installed puppeteer, unmocked', async () => {
    const puppeteer = await import('puppeteer');
    const installed = existsSync(await puppeteer.default.executablePath());

    await expect(isChromiumAvailable()).resolves.toBe(installed);
  }, 30_000);

  it('reports unavailable when resolving the executable throws', async () => {
    const loader = async () => ({
      executablePath: () => { throw new Error('no browser'); }
    });

    await expect(isChromiumAvailable(loader)).resolves.toBe(false);
  });
});

describe('createPdfProvider', () => {
  it('returns null when the feature is disabled, without loading puppeteer', async () => {
    const loader = vi.fn(async () => ({ executablePath: async () => process.execPath }));

    expect(await createPdfProvider(false, loader)).toBeNull();
    expect(loader).not.toHaveBeenCalled();
  });

  it('returns null when the feature is enabled but Chromium is unavailable', async () => {
    const loader = async () => { throw new Error('not installed'); };

    expect(await createPdfProvider(true, loader)).toBeNull();
  });

  it('returns a named provider when Chromium is available', async () => {
    const loader = async () => ({
      executablePath: async () => process.execPath,
      launch: async () => ({ close: async () => undefined, newPage: vi.fn() })
    });
    const provider = await createPdfProvider(true, loader);

    expect(provider?.name).toBe('chromium');
  });
});
