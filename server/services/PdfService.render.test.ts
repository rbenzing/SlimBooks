/**
 * Rendering the same public invoice twice, in a real Chromium.
 *
 * The browser is reused between renders. With its cache on, the second visit
 * revalidates the page, the server answers 304, and the render is rejected as a
 * failed load: a client's download link worked once.
 */
import { describe, it, expect, vi, afterAll } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { isChromiumAvailable } from '../runtime/pdf.js';
import { pdfService } from './PdfService.js';

const server = createServer((req, res) => {
  if (req.headers['if-none-match'] === '"v1"') {
    res.writeHead(304).end();
    return;
  }
  res.writeHead(200, { 'content-type': 'text/html', etag: '"v1"' });
  res.end('<div class="bg-card">Invoice</div>');
});

afterAll(async () => {
  await pdfService.close();
  server.close();
});

describe.skipIf(!(await isChromiumAvailable()))('PDF rendering in Chromium', () => {
  it('renders the same link more than once', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => undefined);
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    for (let attempt = 0; attempt < 2; attempt++) {
      const pdf = await pdfService.generateInvoicePDF(1, 'token', origin);
      expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
    }
  }, 60_000);
});
