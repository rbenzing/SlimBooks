// Email controller for Slimbooks
// Thin HTTP layer over EmailService - no SMTP work or credentials here

import { auditService, actorIp } from '../services/AuditService.js';
import { type Request, type Response } from 'express';
import { emailService } from '../services/EmailService.js';
import { composeInvoiceEmail } from '../services/InvoiceEmailService.js';
import type { Runtime } from '../runtime/types.js';
import { asyncHandler, ValidationError } from '../middleware/index.js';

/**
 * Email configuration state for the settings screen.
 *
 * Reports the host, port and sender so the tab can show what is in use, and
 * which required fields are still blank. Never the password.
 */
export const getEmailStatus = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  res.json({ success: true, data: await emailService.getStatus() });
});

/**
 * Open a real SMTP connection and authenticate.
 *
 * A refused connection is a successful test that answered "no", so the HTTP
 * call succeeds and the verdict travels in the body.
 */
export const testEmailConnection = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  res.json({ success: true, data: await emailService.testConnection() });
});

/**
 * Send an invoice or a reminder. Any signed-in user may, because it is ordinary
 * work; they name the invoice, and the server writes and addresses the message.
 */
export const sendEmail = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { invoiceId, kind } = req.body as { invoiceId?: unknown; kind?: unknown };

  if (typeof invoiceId !== 'number' || !Number.isInteger(invoiceId)) {
    throw new ValidationError('An invoice is required');
  }
  if (kind !== 'invoice' && kind !== 'reminder') {
    throw new ValidationError('Kind must be invoice or reminder');
  }

  const status = await emailService.getStatus();
  if (!status.canSendEmails) {
    throw new ValidationError(
      status.missingFields.length > 0
        ? `Email is not configured - missing: ${status.missingFields.join(', ')}`
        : 'Email sending is switched off'
    );
  }

  const { publicUrl } = (req.app.locals.runtime as Runtime).urls;
  const message = await composeInvoiceEmail(invoiceId, kind, publicUrl);
  const result = await emailService.sendEmail(message);

  await auditService.record({
    action: 'email.send',
    outcome: result.success ? 'success' : 'failure',
    actorUserId: req.user?.id ?? null,
    actorEmail: req.user?.email ?? null,
    ipAddress: actorIp(req),
    targetType: 'invoice',
    targetId: invoiceId,
    details: { kind, to: message.to, subject: message.subject }
  });

  res.json({ success: true, data: result });
});

/**
 * Send the canned test message to the configured sender.
 */
export const sendTestEmail = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const status = await emailService.getStatus();

  if (!status.canSendEmails) {
    throw new ValidationError(
      status.missingFields.length > 0
        ? `Email is not configured - missing: ${status.missingFields.join(', ')}`
        : 'Email sending is switched off'
    );
  }

  res.json({ success: true, data: await emailService.sendTestEmail() });
});
