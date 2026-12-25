/** A large restore over a slow line must not be cut off part-way. */
import { describe, it, expect } from 'vitest';
import express from 'express';
import { createListener } from './app.js';
import type { Runtime } from './runtime/types.js';

describe('the listening server', () => {
  it('allows half an hour for an upload, and no longer for headers', () => {
    const server = createListener({ listener: { tls: 'off' } } as Runtime, express());

    expect(server.requestTimeout).toBe(30 * 60 * 1000);
    expect(server.headersTimeout).toBeLessThanOrEqual(60 * 1000);
  });
});
