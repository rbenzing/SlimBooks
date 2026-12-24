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
  if (req.path.includes('bulk-update') || req.path.endsWith('/refund')) return 'update';
  // Attaching or removing a file changes the record; it neither creates nor deletes one.
  if (req.path.includes('/receipts')) return 'update';
  if (req.method === 'DELETE' || req.path.includes('bulk-delete')) return 'delete';
  return req.method === 'POST' ? 'create' : 'update';
};

/** The body field naming the rows of a bulk change: `payment_ids`, `expenseIds`. */
const listKeyOf = (body: Record<string, unknown>): string | undefined =>
  Object.keys(body).find(key => /(_ids|Ids)$/.test(key) && Array.isArray(body[key]));

/** The ids a request is about to change: one in the path, or a list in the body. */
const targetIds = (req: Request): number[] => {
  const inPath = /^\/(\d+)/.exec(req.path);
  if (inPath) return [Number(inPath[1])];

  const body = (req.body ?? {}) as Record<string, unknown>;
  const key = listKeyOf(body);
  // The bulk routes refuse more than 500, so a longer list changes nothing.
  return key ? (body[key] as unknown[]).map(Number).filter(Number.isInteger).slice(0, 500) : [];
};

const fits = (details: unknown): boolean => JSON.stringify(details).length <= MAX_DETAILS;

/**
 * The details of one change, as as many records as it takes. A bulk delete is
 * the only trace of what it removed, so its earlier values are split across
 * records rather than cut.
 */
const detailsFor = (
  route: string,
  ids: number[],
  before: Record<string, unknown>[],
  sent: unknown
): Record<string, unknown>[] => {
  const whole = { route, before, sent };
  if (fits(whole)) return [whole];

  const body = (sent ?? {}) as Record<string, unknown>;
  const key = listKeyOf(body);
  if (!key) return [{ route, ids, truncated: true }];

  const part = (rows: Record<string, unknown>[]) =>
    ({ route, before: rows, sent: { ...body, [key]: rows.map(row => row.id) } });
  const parts: Record<string, unknown>[] = [];
  let rows: Record<string, unknown>[] = [];
  for (const row of before) {
    if (rows.length > 0 && !fits(part([...rows, row]))) {
      parts.push(part(rows));
      rows = [];
    }
    rows.push(row);
  }
  parts.push(part(rows));
  return parts;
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
      const before = ids.length === 0 ? [] : await databaseService.getMany<Record<string, unknown>>(
        `SELECT * FROM ${TABLE_OF[entity]} WHERE id IN (${ids.map(() => '?').join(',')})`,
        ids
      );
      const action = `${entity}.${verbFor(req)}` as const;

      res.on('finish', () => {
        if (res.statusCode >= 300) return;
        // A handler whose body says nothing, an upload say, supplies its own account.
        const sent: unknown = res.locals.auditSent ?? req.body;
        for (const details of detailsFor(`${req.method} ${req.path}`, ids, before, sent)) {
          void auditService.record({
            action,
            outcome: 'success',
            actorUserId: req.user?.id ?? null,
            actorEmail: req.user?.email ?? null,
            targetType: entity,
            targetId: ids.length === 1 ? ids[0]! : null,
            ipAddress: actorIp(req),
            details
          });
        }
      });
      next();
    } catch (error) {
      next(error);
    }
  };
