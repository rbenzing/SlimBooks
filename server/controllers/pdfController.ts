// PDF controller for Slimbooks
// Handles PDF generation requests
import { type Request, type Response } from 'express';
import { pdfService } from '../services/PdfService.js';
import { invoiceService } from '../services/InvoiceService.js';
import {
  AppError,
  NotFoundError, AuthenticationError,
  ValidationError,
  asyncHandler
} from '../middleware/index.js';
import { routeParam } from '../utils/routeParams.util.js';
import type { Runtime } from '../runtime/types.js';

/**
 * Generate and download invoice PDF for authenticated users
 */
export const downloadInvoicePDF = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const idParam = routeParam(req, 'id');
  if (!idParam) {
    throw new ValidationError('Invoice ID is required');
  }

  const invoiceId = parseInt(idParam, 10);
  if (isNaN(invoiceId)) {
    throw new ValidationError('Invalid invoice ID');
  }

  // Validate invoice exists
  const invoice = await pdfService.getInvoiceForPDF(invoiceId);
  if (!invoice) {
    throw new NotFoundError('Invoice not found');
  }

  try {
    // Generate a proper JWT token for public access
    const { publicUrl } = (req.app.locals.runtime as Runtime).urls;
    const tokenData = await invoiceService.generatePublicInvoiceToken(invoiceId, publicUrl);

    // Generate PDF
    const pdfBuffer = await pdfService.generateInvoicePDF(invoiceId, tokenData.token, publicUrl);

    // Set appropriate headers for PDF download
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Invoice-${invoice.invoice_number || invoiceId}.pdf"`);
    res.setHeader('Content-Length', pdfBuffer.length.toString());
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    // Send PDF buffer
    res.end(pdfBuffer);

    // Optional: Log PDF generation activity
    await pdfService.logPDFActivity(invoiceId, 'download', {
      user_agent: req.get('User-Agent'),
      ip: req.ip,
      timestamp: new Date().toISOString()
    });

  } catch (error) {
    console.error(`Error generating PDF for invoice ${invoiceId}:`, error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    throw new AppError(`Failed to generate PDF: ${errorMessage}`, 500);
  }
});

/**
 * Generate and download invoice PDF for public access with token
 */
export const downloadPublicInvoicePDF = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const idParam = routeParam(req, 'id');
  if (!idParam) {
    throw new ValidationError('Invoice ID is required');
  }

  const invoiceId = parseInt(idParam, 10);
  const token = req.query.token as string;

  if (isNaN(invoiceId)) {
    throw new ValidationError('Invalid invoice ID');
  }

  if (!token) {
    throw new ValidationError('Access token is required');
  }

  // Before anything is rendered: a link that does not open the invoice must not
  // start a browser, or say whether the invoice exists.
  let invoice;
  try {
    invoice = await invoiceService.getPublicInvoiceById(invoiceId, token);
  } catch {
    throw new AuthenticationError('Invalid or expired invoice link');
  }

  try {
    // Generate PDF
    const pdfBuffer = await pdfService.generateInvoicePDF(
      invoiceId,
      token,
      (req.app.locals.runtime as Runtime).urls.publicUrl
    );

    // Set appropriate headers for PDF download
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="Invoice-${invoice.invoice_number || invoiceId}.pdf"`);
    res.setHeader('Content-Length', pdfBuffer.length.toString());
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    // Send PDF buffer
    res.end(pdfBuffer);

    // Optional: Log PDF generation activity
    await pdfService.logPDFActivity(invoiceId, 'public_download', {
      token_used: true,
      user_agent: req.get('User-Agent'),
      ip: req.ip,
      timestamp: new Date().toISOString()
    });

  } catch (error) {
    console.error(`Error generating public PDF for invoice ${invoiceId}:`, error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    throw new AppError(`Failed to generate PDF: ${errorMessage}`, 500);
  }
});

/**
 * Generate PDF for custom page/report
 */
export const generatePagePDF = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { url, filename, options } = req.body;

  if (!url || typeof url !== 'string') {
    throw new ValidationError('URL is required');
  }

  let safeUrl: URL;
  try {
    safeUrl = new URL(url);
  } catch {
    throw new ValidationError('Invalid URL');
  }

  if (!['http:', 'https:'].includes(safeUrl.protocol)) {
    throw new ValidationError('Only HTTP/HTTPS URLs are allowed');
  }

  if (safeUrl.username || safeUrl.password) {
    throw new ValidationError('URLs with embedded credentials are not allowed');
  }

  const { pdfAllowedHosts } = (req.app.locals.runtime as Runtime).urls;
  if (!pdfAllowedHosts.includes(safeUrl.hostname.toLowerCase())) {
    throw new ValidationError('URL host is not allowed');
  }

  if (safeUrl.pathname.includes('..')) {
    throw new ValidationError('Invalid URL path');
  }

  const normalizedUrl = safeUrl.toString();

  try {
    const pdfBuffer = await pdfService.generatePagePDF(normalizedUrl, pdfAllowedHosts, options);

    // Set appropriate headers for PDF download
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="${filename || 'report.pdf'}"`);
    res.setHeader('Content-Length', pdfBuffer.length.toString());
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.setHeader('Pragma', 'no-cache');
    res.setHeader('Expires', '0');

    // Send PDF buffer
    res.end(pdfBuffer);

  } catch (error) {
    console.error(`Error generating PDF for URL ${normalizedUrl}:`, error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    throw new AppError(`Failed to generate PDF: ${errorMessage}`, 500);
  }
});

/**
 * Get PDF service status
 */
export const getPDFServiceStatus = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  try {
    const status = pdfService.getStatus();

    res.json({
      success: true,
      data: {
        status: status.initialized && status.browserConnected ? 'healthy' : 'unhealthy',
        initialized: status.initialized,
        browserConnected: status.browserConnected,
        timestamp: new Date().toISOString()
      }
    });

  } catch (error) {
    console.error('Error getting PDF service status:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    throw new AppError(`Failed to get PDF service status: ${errorMessage}`, 500);
  }
});

/**
 * Initialize PDF service (if not already initialized)
 */
export const initializePDFService = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  try {
    await pdfService.initialize();

    res.json({
      success: true,
      message: 'PDF service initialized successfully',
      data: pdfService.getStatus()
    });

  } catch (error) {
    console.error('Error initializing PDF service:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    throw new AppError(`Failed to initialize PDF service: ${errorMessage}`, 500);
  }
});

/**
 * Update PDF format settings
 */
export const updatePDFFormat = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  const { format } = req.body;

  if (!format) {
    throw new ValidationError('PDF format is required');
  }

  try {
    await pdfService.updatePDFFormat(format);

    res.json({
      success: true,
      message: 'PDF format updated successfully',
      data: { format }
    });

  } catch (error) {
    console.error('Error updating PDF format:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    throw new AppError(`Failed to update PDF format: ${errorMessage}`, 500);
  }
});

/**
 * Get current PDF format setting
 */
export const getPDFFormat = asyncHandler(async (req: Request, res: Response): Promise<void> => {
  try {
    const format = await pdfService.getPDFFormat();

    res.json({
      success: true,
      data: { format }
    });

  } catch (error) {
    console.error('Error getting PDF format:', error);
    const errorMessage = error instanceof Error ? error.message : 'Unknown error';
    throw new AppError(`Failed to get PDF format: ${errorMessage}`, 500);
  }
});