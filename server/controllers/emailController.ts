// Email controller for Slimbooks
// Thin HTTP layer over EmailService - no SMTP work or credentials here

import { auditService, actorIp } from '../services/AuditService.js';
import { type Request, type Response } from 'express';
import { emailService } from '../services/EmailService.js';
import { isValidEmail } from '../utils/email.util.js';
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
 * Send an email — invoices and reminders go through here.
 *
 * Any signed-in user may send, because sending an invoice is ordinary work,
 * but neither end of the message is fully theirs to choose. The sender address
 * comes from the configured settings, so this cannot be used to send as someone
 * else; and the recipient must be an address this installation already knows,
 * so it cannot be used to send to anyone else either.
 *
 * Without that second check the endpoint was an open mail relay: arbitrary HTML
 * to any address on the internet, carrying the install's own domain and SMTP
 * reputation, available to every account including one created through open
 * signup.
 */
export const sendEmail = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { to, subject, html, text } = req.body as {
    to?: string; subject?: string; html?: string; text?: string;
  };

  if (!to || typeof to !== 'string' || !isValidEmail(to)) {
    throw new ValidationError('A valid recipient address is required');
  }
  if (!subject || typeof subject !== 'string') {
    throw new ValidationError('A subject is required');
  }
  if (!html || typeof html !== 'string') {
    throw new ValidationError('Message content is required');
  }

  // Checked before the configuration state, so an unknown recipient reads the
  // same whether or not SMTP happens to be set up. Deliberately the same message
  // for "no such contact" as for "soft-deleted contact": this endpoint should
  // not become a way to test which addresses the install holds.
  if (!(await emailService.isKnownRecipient(to))) {
    throw new ValidationError('Recipient must be a client or a user of this installation');
  }

  const status = await emailService.getStatus();
  if (!status.canSendEmails) {
    throw new ValidationError(
      status.missingFields.length > 0
        ? `Email is not configured - missing: ${status.missingFields.join(', ')}`
        : 'Email sending is switched off'
    );
  }

  const result = await emailService.sendEmail({ to, subject, html, ...(text ? { text } : {}) });

  await auditService.record({
    action: 'email.send',
    outcome: result.success ? 'success' : 'failure',
    actorUserId: req.user?.id ?? null,
    actorEmail: req.user?.email ?? null,
    ipAddress: actorIp(req),
    details: { to, subject }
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
