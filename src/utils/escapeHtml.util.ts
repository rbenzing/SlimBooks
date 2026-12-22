export const escapeHtml = (value: string): string =>
  value.replace(/[&<>"']/g, char => `&#${char.charCodeAt(0)};`);

/** A copy of `record` with every string field safe to interpolate into HTML. */
export const escapeHtmlValues = <T extends object>(record: T): T =>
  Object.fromEntries(
    Object.entries(record).map(([key, value]) => [key, typeof value === 'string' ? escapeHtml(value) : value])
  ) as T;
