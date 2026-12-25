// Database controller - handles database backup and restore operations
import { type NextFunction, type Request, type RequestHandler, type Response } from 'express';
import { chmodSync, createReadStream, existsSync, unlinkSync, statSync } from 'fs';
import { copyFile, readdir, rm } from 'fs/promises';
import { pipeline } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { basename, dirname, join } from 'node:path';
import multer from 'multer';
import Database from 'better-sqlite3';
import { activeDatabase, closeDatabase, initializeDatabase } from '../database/index.js';
import { missingColumns } from '../database/schemas/tables.schema.js';
import { databaseService } from '../core/DatabaseService.js';
import { auditService, actorIp } from '../services/AuditService.js';
import type { Runtime } from '../runtime/types.js';

/**
 * Staging area for an uploaded database file, built on first use.
 *
 * It was `dest: 'temp/'` — a relative path resolved against the working
 * directory, which is the kind of path arithmetic that belongs to the runtime
 * and nowhere else. multer's disk storage creates that directory in its
 * constructor, so the expression ran at module load: on a read-only container
 * filesystem the process died with ENOENT before serving a request, and did so
 * even under MySQL, where both handlers here refuse to run at all. It survived
 * in development only because a `temp/` directory happens to exist in the
 * checkout.
 *
 * DATA_DIR is the right home: what is being staged is the database, and that
 * directory is writable wherever SQLite is in use.
 */
let stagedUpload: RequestHandler | null = null;

/** Uploads stream to disk, so this bounds disk use rather than memory. */
const RESTORE_LIMIT_BYTES = 1024 * 1024 * 1024;

/** How many copies of replaced databases stay beside the live one. */
const KEPT_COPIES = 3;

/** What to answer when the upload itself is refused. */
export const uploadRefusal = (error: Error): { status: number; error: string } => {
  if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
    return {
      status: 413,
      error: 'The file is over the 1 GB restore limit. Restore it on the server instead: ' +
        'stop SlimBooks and put the file in place of the database.'
    };
  }
  // A system error is the server's trouble, and its message names server paths.
  if ('errno' in error) return { status: 500, error: 'The server could not save the upload.' };

  return { status: 400, error: error.message };
};

/** Each import leaves a whole copy of the books; only the newest few are kept. */
const pruneReplacedCopies = async (dbPath: string): Promise<void> => {
  const prefix = `${basename(dbPath)}.backup-`;

  try {
    const copies = (await readdir(dirname(dbPath)))
      .filter(name => name.startsWith(prefix) && /^\d+$/.test(name.slice(prefix.length)))
      .sort((a, b) => Number(b.slice(prefix.length)) - Number(a.slice(prefix.length)));

    await Promise.all(copies.slice(KEPT_COPIES).map(name => rm(join(dirname(dbPath), name), { force: true })));
  } catch (error) {
    console.warn('Could not remove old database copies:', error);
  }
};

const stageUpload = (req: Request, res: Response, next: NextFunction): void => {
  if (stagedUpload === null) {
    const runtime = req.app.locals.runtime as Runtime;

    stagedUpload = multer({
      dest: join(runtime.paths.dataDir, 'imports'),
      limits: {
        fileSize: RESTORE_LIMIT_BYTES,
      },
      fileFilter: (_req, file, cb) => {
        // Accept only database files
        if (file.originalname.match(/\.(db|sqlite|sqlite3)$/i)) {
          cb(null, true);
        } else {
          cb(new Error('Only database files (.db, .sqlite, .sqlite3) are allowed'));
        }
      }
    }).single('database');
  }

  stagedUpload(req, res, (error?: unknown) => {
    if (!error) {
      next();
      return;
    }
    console.error('Database upload refused:', error);
    const refusal = uploadRefusal(error as Error);
    res.status(refusal.status).json({ success: false, error: refusal.error });
  });
};

// Export database
/**
 * Both endpoints below move the SQLite file itself — snapshotting it,
 * replacing it wholesale. None of that has a MySQL counterpart, and a
 * handler that half-works is worse than one that says so: an operator who
 * downloads a "backup" that is not a backup finds out at restore time.
 *
 * 501 rather than 404: the route exists, the operation does not apply here.
 */
const refuseUnlessSqlite = (runtime: Runtime, res: Response, action: string): boolean => {
  if (runtime.database.driver === 'sqlite') return true;

  res.status(501).json({
    success: false,
    error:
      `Database ${action} moves the SQLite file, which the ${runtime.database.driver} driver ` +
      'does not have. Use mysqldump, or npm run db:export / db:import.'
  });

  return false;
};

export const exportDatabase = async (req: Request, res: Response): Promise<void> => {
  try {
    const runtime = req.app.locals.runtime as Runtime;
    if (!refuseUnlessSqlite(runtime, res, 'download')) return;

    const dbPath = runtime.paths.dbFile;

    if (!existsSync(dbPath)) {
      res.status(404).json({
        success: false,
        error: 'Database file not found'
      });
      return;
    }

    // Recorded before the stream rather than after: a download that fails
    // halfway still means the file left the building, and this is the single
    // most sensitive read in the application — it carries every hash and
    // credential in the install.
    await auditService.record({
      action: 'database.export',
      outcome: 'success',
      actorUserId: req.user?.id ?? null,
      actorEmail: req.user?.email ?? null,
      ipAddress: actorIp(req)
    });

    // A copy taken in one step. The live file changes under a slow download, and
    // the copy then mixes pages from before and after.
    const snapshot = join(runtime.paths.dataDir, `export-${randomUUID()}.db`);
    await databaseService.executeQuery('VACUUM INTO ?', [snapshot]);
    const discard = () => rm(snapshot, { force: true }).catch((error: Error) => {
      console.error(`Could not remove the export copy ${snapshot}:`, error);
    });

    try {
      chmodSync(snapshot, 0o600);
      res.setHeader('Content-Type', 'application/octet-stream');
      res.setHeader('Content-Disposition', 'attachment; filename=slimbooks-export.db');
      res.setHeader('Content-Length', statSync(snapshot).size);
    } catch (error) {
      await discard();
      throw error;
    }

    // Also closes the file when the client gives up part-way.
    pipeline(createReadStream(snapshot), res, error => {
      if (error) console.error('Database export stream error:', error);
      else console.log('Database export completed successfully');
      void discard();
    });

  } catch (error) {
    console.error('Database export error:', error);
    res.status(500).json({
      success: false,
      error: 'Failed to export database'
    });
  }
};

/** Present in every release's database, so an older backup still imports. */
const REQUIRED_TABLES = ['users', 'settings', 'clients', 'invoices'];

/**
 * Why an uploaded file must not replace the books, or null if it may.
 *
 * Checked before the live database is touched: any SQLite file opens and
 * migrates happily, and one without users reopens first-run setup to anyone.
 */
const rejectionReason = (path: string): string | null => {
  const notOurs = 'The file is not a SlimBooks database.';
  let candidate: Database.Database | null = null;

  try {
    candidate = new Database(path, { readonly: true, fileMustExist: true });

    if (candidate.pragma('integrity_check', { simple: true }) !== 'ok') {
      return 'The database file is damaged.';
    }

    // sqlite-only: this reads the uploaded SQLite file, never the live database.
    const tables = new Set(
      candidate.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all()
    );
    if (!REQUIRED_TABLES.every(table => tables.has(table))) return notOurs;

    const admins = candidate.prepare("SELECT COUNT(*) FROM users WHERE role = 'admin'").pluck().get();

    return admins === 0 ? 'The database has no administrator account.' : null;
  } catch {
    return notOurs;
  } finally {
    candidate?.close();
  }
};

// Import database
export const importDatabase = [
  // Refuse before staging, so a MySQL install never creates the directory for
  // an upload it is about to decline.
  (req: Request, res: Response, next: NextFunction): void => {
    const runtime = req.app.locals.runtime as Runtime;
    if (!refuseUnlessSqlite(runtime, res, 'upload')) return;

    stageUpload(req, res, next);
  },
  async (req: Request, res: Response): Promise<void> => {
    try {
      const runtime = req.app.locals.runtime as Runtime;
      if (!refuseUnlessSqlite(runtime, res, 'upload')) return;

      if (!req.file) {
        res.status(400).json({
          success: false,
          error: 'No database file provided'
        });
        return;
      }

      const uploadedFilePath = req.file.path;
      const dbPath = runtime.paths.dbFile;
      const walPath = `${dbPath}-wal`;
      const shmPath = `${dbPath}-shm`;

      const rejection = rejectionReason(uploadedFilePath);
      if (rejection !== null) {
        unlinkSync(uploadedFilePath);
        res.status(400).json({ success: false, error: rejection });
        return;
      }

      // Create backup of current database
      const backupPath = `${dbPath}.backup-${Date.now()}`;
      
      try {
        // Close database connection to release file lock
        console.log('Closing database connection...');
        await closeDatabase();

        if (existsSync(dbPath)) {
          await copyFile(dbPath, backupPath);
          console.log('Current database backed up to:', backupPath);
        }

        // Clean up any existing WAL/SHM files
        if (existsSync(walPath)) {
          unlinkSync(walPath);
          console.log('Removed existing WAL file');
        }

        if (existsSync(shmPath)) {
          unlinkSync(shmPath);
          console.log('Removed existing SHM file');
        }

        // Replace current database with uploaded file
        await copyFile(uploadedFilePath, dbPath);
        console.log('Database imported successfully from:', req.file.originalname);

        // Reconnect to the new database
        console.log('Reconnecting to database...');
        await initializeDatabase(runtime);

        // Setup skips a table that already exists, whatever shape it is.
        const missing = await missingColumns(activeDatabase());
        if (missing.length > 0) {
          throw new Error(`The database is missing columns this version needs: ${missing.join(', ')}`);
        }

        // Checkpoint the new database to ensure proper WAL initialization
        try {
          // sqlite-only: refuseUnlessSqlite() returned already on any other driver.
          console.log('Checkpointing new database...');
          databaseService.executeQuery('PRAGMA wal_checkpoint(FULL)');
          console.log('New database checkpoint completed');
        } catch (checkpointError) {
          console.warn('New database checkpoint failed:', checkpointError);
        }

        // Clean up uploaded file
        unlinkSync(uploadedFilePath);
        await pruneReplacedCopies(dbPath);

        // Written after the swap and reconnect, deliberately. Recorded before,
        // it would land in the database this request is about to overwrite and
        // vanish with it; recorded here it lands in the database the install
        // actually carries forward, which is the one anyone will later read.
        await auditService.record({
          action: 'database.import',
          outcome: 'success',
          actorUserId: req.user?.id ?? null,
          actorEmail: req.user?.email ?? null,
          ipAddress: actorIp(req),
          details: { uploadedFilename: req.file.originalname }
        });

        res.json({
          success: true,
          message: 'Database imported successfully'
        });

      } catch (importError) {
        // If import fails, restore backup. The failed file is closed first and
        // its WAL removed, or it would be replayed over the restored books.
        await closeDatabase();

        if (existsSync(backupPath)) {
          for (const leftover of [walPath, shmPath]) {
            if (existsSync(leftover)) unlinkSync(leftover);
          }
          await copyFile(backupPath, dbPath);
          console.log('Database restored from backup due to import failure');
        }

        // Always try to reconnect the database, even if import failed
        try {
          console.log('Reconnecting to database after import failure...');
          await initializeDatabase(runtime);
          // The books are back, so the copy only takes the place of an older one.
          await rm(backupPath, { force: true });
        } catch (reconnectError) {
          console.error('Failed to reconnect to database:', reconnectError);
        }

        throw importError;
      }

    } catch (error) {
      console.error('Database import error:', error);
      
      // Clean up uploaded file if it exists
      if (req.file?.path && existsSync(req.file.path)) {
        unlinkSync(req.file.path);
      }

      res.status(500).json({
        success: false,
        error: error instanceof Error ? error.message : 'Failed to import database'
      });
    }
  }
];