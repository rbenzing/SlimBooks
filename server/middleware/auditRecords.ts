// Audit trail for changes to the books, applied to a whole router.

import type { NextFunction, Request, Response } from 'express';
import { databaseService } from '../core/DatabaseService.js';
import { actorIp, auditService, type FinancialEntity } from '../services/AuditService.js';

const TABLE_OF: Record<FinancialEntity, string> = {
  invoice: 'invoices',
  payment: 'payments',
  expense: 'expenses',
  client: 'clients'
};

/** Routes that answer a POST without changing a record. */
const NOT_A_CHANGE = /\/(public-token|generate-number)$/;

/** `audit_log.details` is TEXT, which MySQL caps at 64 KB. */
const MAX_DETAILS = 60_000;

const verbFor = (req: Request): 'create' | 'update' | 'delete' | 'import' => {
  if (req.path.includes('bulk-import')) return 'import';
  // Attaching or removing a file changes the record; it neither creates nor deletes one.
  if (req.path.includes('/receipts')) return 'update';
  if (req.method === 'DELETE' || req.path.includes('bulk-delete')) return 'delete';
  return req.method === 'POST' ? 'create' : 'update';
};

/** The ids a request is about to change: one in the path, or a list in the body. */
const targetIds = (req: Request): number[] => {
  const inPath = /^\/(\d+)/.exec(req.path);
  if (inPath) return [Number(inPath[1])];

  const body = (req.body ?? {}) as Record<string, unknown>;
  const listed = Object.entries(body).find(([key]) => key.endsWith('_ids'))?.[1];
  return Array.isArray(listed) ? listed.map(Number).filter(Number.isInteger).slice(0, 500) : [];
};

/**
 * Record every successful change made through a router, with the rows as they
 * were before it.
 */
export const auditRecords = (entity: FinancialEntity) =>
  async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    if (req.method === 'GET' || req.method === 'HEAD' || NOT_A_CHANGE.test(req.path)) {
      next();
      return;
    }

    try {
      const ids = targetIds(req);
      const before = ids.length === 0 ? [] : await databaseService.getMany(
        `SELECT * FROM ${TABLE_OF[entity]} WHERE id IN (${ids.map(() => '?').join(',')})`,
        ids
      );
      const action = `${entity}.${verbFor(req)}` as const;

      res.on('finish', () => {
        if (res.statusCode >= 300) return;
        // A handler whose body says nothing, an upload say, supplies its own account.
        const sent: unknown = res.locals.auditSent ?? req.body;
        const details = { route: `${req.method} ${req.path}`, before, sent };
        void auditService.record({
          action,
          outcome: 'success',
          actorUserId: req.user?.id ?? null,
          actorEmail: req.user?.email ?? null,
          targetType: entity,
          targetId: ids.length === 1 ? ids[0]! : null,
          ipAddress: actorIp(req),
          details: JSON.stringify(details).length > MAX_DETAILS
            ? { route: details.route, ids, truncated: true }
            : details
        });
      });
      next();
    } catch (error) {
      next(error);
    }
  };
