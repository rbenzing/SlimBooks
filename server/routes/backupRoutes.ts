// Backup routes - whether the books are being backed up, for the admin to see.
import { Router, type Request, type Response } from 'express';
import { requireAuth, requireAdmin } from '../middleware/auth.js';
import { getBackupConfig } from '../database/config/sqlite.config.js';
import { backupProblem, backupService } from '../services/BackupService.js';
import type { BackupStatus } from '../types/api.types.js';
import type { Runtime } from '../runtime/types.js';

export const createBackupRoutes = (runtime: Runtime): Router => {
  const router: Router = Router();

  router.get('/status', requireAuth, requireAdmin, async (_req: Request, res: Response): Promise<void> => {
    try {
      const config = getBackupConfig(runtime.paths.dataDir);
      // With no scheduler here nothing ever runs the job, whatever BACKUP_ENABLED says.
      const enabled = config.enabled && runtime.features.scheduler;
      const lastBackupAt = await backupService.newestBackupTime(config.directory);
      const { lastError } = backupService;

      const data: BackupStatus = {
        enabled,
        directory: config.directory,
        lastBackupAt,
        lastError,
        problem: backupProblem({
          enabled, lastBackupAt, lastError, uptimeMs: process.uptime() * 1000, now: Date.now()
        })
      };

      res.json({ success: true, data });
    } catch (error) {
      console.error('Error reading backup status:', error);
      res.status(500).json({ success: false, error: 'Failed to read backup status' });
    }
  });

  return router;
};
