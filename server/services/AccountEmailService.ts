// Password reset and address verification messages.
//
// Built here rather than in the browser: the link carries a secret that must
// reach the mailbox and nothing else.

import { emailService } from './EmailService.js';

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

const send = async (
  to: string,
  name: string,
  subject: string,
  request: string,
  link: string,
  validForMs: number
): Promise<void> => {
  const hours = Math.round(validForMs / 3_600_000);
  const validity = `This link expires in ${hours} hour${hours === 1 ? '' : 's'}.`;
  const ignore = 'If you did not ask for this, ignore this email.';

  const result = await emailService.sendEmail({
    to,
    subject,
    text: `Hi ${name},\n\n${request}\n${link}\n\n${validity} ${ignore}`,
    html:
      `<p>Hi ${escapeHtml(name)},</p><p>${request}</p>` +
      `<p><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></p><p>${validity} ${ignore}</p>`
  });

  if (!result.success) {
    console.error(`Could not send "${subject}": ${result.message}`);
  }
};

export const sendPasswordResetEmail = (to: string, name: string, link: string, validForMs: number) =>
  send(to, name, 'Reset your Slimbooks password', 'Set a new password here:', link, validForMs);

export const sendVerificationEmail = (to: string, name: string, link: string, validForMs: number) =>
  send(to, name, 'Verify your Slimbooks email address', 'Confirm your email address here:', link, validForMs);
