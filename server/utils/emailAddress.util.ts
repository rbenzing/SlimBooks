// The one spelling an email address is stored and looked up in.

import { body } from 'express-validator';

/**
 * Trim and lowercase, nothing else. Stripping dots or "+tags" changes which
 * address was typed, and every write has to agree with every lookup.
 */
export const normalizeEmail = (email: unknown): string =>
  typeof email === 'string' ? email.trim().toLowerCase() : '';

/**
 * How accounts created before `normalizeEmail` above were stored:
 * express-validator's default, which drops Gmail dots and "+tags". Only for
 * finding those accounts, never for writing.
 */
export const legacyEmailForm = async (email: string): Promise<string> => {
  const request = { body: { email: normalizeEmail(email) as string | false } };
  await body('email').normalizeEmail().run(request);
  return request.body.email || normalizeEmail(email);
};
