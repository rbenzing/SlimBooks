import { describe, it, expect } from 'vitest';
import { isValidEmail } from './email.util.js';

describe('isValidEmail', () => {
  it.each([
    'a@b.co',
    'first.last+tag@sub.example.com',
    'a@b..c',
    'a@..b',
    'a..b@c.d'
  ])('accepts %j', address => {
    expect(isValidEmail(address)).toBe(true);
  });

  it.each([
    '', 'a', '@b.co', 'a@', 'a@b', 'a@.b', 'a@b.', 'a@.',
    'a@@b.co', 'a@b@c.co', 'a b@c.co', 'a@b .co', 'a@b.co\n'
  ])('refuses %j', address => {
    expect(isValidEmail(address)).toBe(false);
  });

  it('stays fast on input built to make a regular expression backtrack', () => {
    // CodeQL js/polynomial-redos: the old pattern took seconds on this, and a
    // 10 MB request body allows far longer, with the event loop held throughout.
    const hostile = `a@${'.'.repeat(80_000)}@`;
    const started = performance.now();

    expect(isValidEmail(hostile)).toBe(false);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
