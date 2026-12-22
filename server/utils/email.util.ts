// The two halves share no character, so matching is linear. The dot in the
// domain is checked separately: a pattern that looks for it backtracks.
const SHAPE = /^[^\s@]+@[^\s@]+$/;

/** `local@domain`, with a dot inside the domain rather than at either end. */
export const isValidEmail = (email: string): boolean =>
  SHAPE.test(email) && email.slice(email.indexOf('@') + 1).slice(1, -1).includes('.');
