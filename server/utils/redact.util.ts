/** A URL as it may be logged: a link token opens the document it names. */
export const redactUrl = (url = ''): string => url.replace(/([?&]token=)[^&#\s]*/gi, '$1[redacted]');
