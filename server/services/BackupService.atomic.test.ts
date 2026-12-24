/**
 * A backup interrupted partway (disk full, killed process) must not pass for
 * today's backup: it would stop the retry, and later pruning would remove the
 * good copies.
 */
import { describe, it, expect, vi } from 'vitest';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type * as Fs from 'node:fs/promises';
import type { IDatabase } from '../types/database.types.js';

vi.mock('node:fs/promises', async importActual => {
  const actual = await importActual<typeof Fs>();
  return {
    ...actual,
    writeFile: async (path: string): Promise<void> => {
      await actual.writeFile(path, '{"version":2,"tab');
      throw new Error('ENOSPC: no space left on device');
    }
  };
});

const { backupService } = await import('./BackupService.js');

describe('a backup that fails partway', () => {
  it('leaves nothing that counts as a backup', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'slimbooks-atomic-'));
    const settings = { directory, retentionDays: 30, hour: 0, minute: 0 };
    const db = {
      tableExists: async () => false,
      transaction: async (read: () => Promise<unknown>) => read(),
      dialect: { name: 'sqlite' }
    } as unknown as IDatabase;

    try {
      await expect(backupService.run(db, settings)).rejects.toThrow('ENOSPC');

      expect(await backupService.newestBackupTime(directory)).toBeNull();
      expect(readdirSync(directory)).toEqual([]);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });
});
