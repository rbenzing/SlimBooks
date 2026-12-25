// Email client service
//
// SMTP is handled entirely by the server, which is the only place the mail
// password is read. This file is a thin client over /api/email and holds no
// credentials.
//
// The previous version simulated everything: testConnection() checked that the
// host contained a dot and the username an "@", then reported success, and
// sendEmail() waited a second and returned "sent (simulated)". Invoices
// reported as delivered were never delivered.

import { authenticatedFetch } from '@/utils/api';
import { type SmtpStatus } from '@/types';

/** Shape every endpoint in this API answers with. */
interface ApiEnvelope<T> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
}

export interface EmailOperationResult {
  success: boolean;
  message: string;
}

/**
 * Calls an endpoint and unwraps the envelope.
 *
 * A refused SMTP connection comes back as a 200 whose body says
 * `success: false` — that is an answer, not a transport failure. Only a genuine
 * request failure is turned into a rejected result.
 */
const request = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const response = await authenticatedFetch(`/api/email${path}`, init);
  const payload = await response.json() as ApiEnvelope<T>;

  if (!response.ok || !payload.success || payload.data === undefined) {
    throw new Error(payload.error || payload.message || 'Email request failed');
  }

  return payload.data;
};

export class EmailService {
  private static instance: EmailService;

  static getInstance(): EmailService {
    if (!EmailService.instance) {
      EmailService.instance = new EmailService();
    }
    return EmailService.instance;
  }

  /**
   * Whether email is switched on, whether it is fully configured, and which
   * fields are still missing. Carries no password.
   */
  async getStatus(): Promise<SmtpStatus> {
    return request<SmtpStatus>('/status');
  }

  /**
   * Open a real SMTP connection and authenticate, without sending anything.
   */
  async testConnection(): Promise<EmailOperationResult> {
    try {
      return await request<EmailOperationResult>('/test-connection', { method: 'POST' });
    } catch (error) {
      return { success: false, message: (error as Error).message };
    }
  }

  /**
   * Send the canned test message to the configured sender address.
   */
  async sendTestEmail(): Promise<EmailOperationResult> {
    try {
      return await request<EmailOperationResult>('/test', { method: 'POST' });
    } catch (error) {
      return { success: false, message: (error as Error).message };
    }
  }

  /**
   * Email an invoice or a reminder about one. The server writes the message and
   * addresses it to the invoice's client.
   */
  async sendInvoice(invoiceId: number, kind: 'invoice' | 'reminder'): Promise<EmailOperationResult> {
    try {
      return await request<EmailOperationResult>('/send', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ invoiceId, kind })
      });
    } catch (error) {
      return { success: false, message: (error as Error).message };
    }
  }

}

export const emailService = EmailService.getInstance();
