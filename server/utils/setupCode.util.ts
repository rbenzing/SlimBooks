// The code that makes the first administrator. Only someone who can read the
// server's log has it, so reaching the port first is no longer enough.
//
// Derived from the signing secret rather than stored: every restart and every
// instance of an install agree on it.

import { createHmac, timingSafeEqual } from 'node:crypto';
import { authConfig } from '../config/index.js';

export const setupCode = (): string =>
  createHmac('sha256', authConfig.jwtSecret)
    .update('slimbooks-setup')
    .digest('hex')
    .slice(0, 12)
    .toUpperCase()
    .replace(/(.{4})(?=.)/g, '$1-');

const plain = (value: string): Buffer => Buffer.from(value.replace(/[\s-]/g, '').toUpperCase());

export const isSetupCode = (candidate: unknown): boolean => {
  if (typeof candidate !== 'string') return false;
  const [given, expected] = [plain(candidate), plain(setupCode())];
  return given.length === expected.length && timingSafeEqual(given, expected);
};
