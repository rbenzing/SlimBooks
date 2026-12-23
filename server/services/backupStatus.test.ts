/** Backups are on unless switched off, and an admin is told when they are not working. */
import { describe, it, expect, afterEach, vi } from 'vitest';
import { getBackupConfig } from '../database/config/sqlite.config.js';
import { backupProblem } from './BackupService.js';

afterEach(() => vi.unstubAllEnvs());

describe('getBackupConfig', () => {
  it.each(['', 'true', 'yes'])('backs up when BACKUP_ENABLED is "%s"', value => {
    vi.stubEnv('BACKUP_ENABLED', value);
    expect(getBackupConfig('data').enabled).toBe(true);
  });

  it('backs up when nothing is set', () => {
    vi.stubEnv('BACKUP_ENABLED', undefined);
    expect(getBackupConfig('data').enabled).toBe(true);
  });

  it.each(['false', 'FALSE', 'off', '0', 'no'])('stays off when BACKUP_ENABLED is "%s"', value => {
    vi.stubEnv('BACKUP_ENABLED', value);
    expect(getBackupConfig('data').enabled).toBe(false);
  });
});

describe('backupProblem', () => {
  const HOUR = 3_600_000;
  const now = 1_800_000_000_000;
  const healthy = { enabled: true, lastBackupAt: now - 20 * HOUR, lastError: null, uptimeMs: 100 * HOUR, now };

  it.each([
    ['nothing is wrong', {}, null],
    ['backups are switched off', { enabled: false }, 'off'],
    ['the last attempt failed', { lastError: 'disk full' }, 'failed'],
    ['the newest backup is two days old', { lastBackupAt: now - 49 * HOUR }, 'stale'],
    ['a day has passed with none', { lastBackupAt: null }, 'stale'],
    ['the server only just started', { lastBackupAt: null, uptimeMs: HOUR }, null]
  ])('when %s', (_name, over, expected) => {
    expect(backupProblem({ ...healthy, ...over })).toBe(expected);
  });
});
