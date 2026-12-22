/**
 * `options` on `POST /api/pdf/page` comes from the request body. Spread into
 * `page.pdf()`, `options.path` wrote the PDF over any file the server could.
 */

import { describe, it, expect, vi } from 'vitest';
import type { PDFOptions } from 'puppeteer';
import { PdfService } from './PdfService.js';

const render = async (options: unknown): Promise<PDFOptions> => {
  const pdf = vi.fn().mockResolvedValue(Buffer.from('%PDF'));
  const service = new PdfService();
  Object.assign(service, {
    isInitialized: true,
    browser: {
      newPage: async () => ({ setViewport: vi.fn(), goto: vi.fn(), pdf, close: vi.fn() })
    }
  });

  await service.generatePagePDF('http://localhost/reports', ['localhost'], options);

  return pdf.mock.calls[0]?.[0] as PDFOptions;
};

describe('generatePagePDF options', () => {
  it('never forwards path or other unlisted options', async () => {
    const used = await render({ path: '/etc/passwd', headerTemplate: '<script>', timeout: 0 });

    expect(Object.keys(used).sort()).toEqual(['format', 'margin', 'printBackground']);
  });

  it('forwards the whitelisted options', async () => {
    const options = { format: 'Letter', landscape: true, printBackground: false, margin: { top: '1in', left: 0 } };

    expect(await render(options)).toEqual(options);
  });

  it('drops values of the wrong type', async () => {
    const used = await render({
      format: 'Napkin',
      landscape: 'yes',
      printBackground: 1,
      margin: { top: { path: 'x' }, right: '1; rm' }
    });

    expect(used).toEqual({
      format: 'A4',
      printBackground: true,
      margin: { top: '20px', right: '20px', bottom: '20px', left: '20px' }
    });
  });

  it('copes with options that are not an object', async () => {
    expect((await render('path')).format).toBe('A4');
  });
});
