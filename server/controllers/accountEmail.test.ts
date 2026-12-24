/**
 * Password reset and email verification. Neither ever sent an email: the reset
 * request had no route, and nothing created a verification token.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import express from 'express';
import { request as httpRequest, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { Runtime } from '../runtime/types.js';

const authService = {
  getUserByEmail: vi.fn(),
  createUser: vi.fn(async () => 7),
  updateUserProfile: vi.fn(async () => true),
  getUserById: vi.fn(async () => ({ id: 3 })),
  hasAccounts: vi.fn(async () => true),
  isCurrentPassword: vi.fn(async () => true),
  isEmailVerificationRequired: vi.fn(async () => false)
};
const tokenService = {
  createPasswordResetToken: vi.fn(async () => 'reset-token'),
  createEmailVerificationToken: vi.fn(async () => 'verify-token')
};
const emailService = {
  getStatus: vi.fn(async () => ({ canSendEmails: true })),
  sendEmail: vi.fn(async (_message: { to: string; html: string; text: string }) => ({ success: true, message: 'sent' }))
};
vi.mock('../services/SettingsService.js', () => ({
  settingsService: { getPasswordPolicy: async () => ({ minLength: 8 }) }
}));
vi.mock('../services/AuthService.js', () => ({ authService }));
vi.mock('../services/TokenService.js', () => ({ tokenService }));
vi.mock('../services/EmailService.js', () => ({ emailService }));
vi.mock('../services/AuditService.js', () => ({ auditService: { record: vi.fn() }, actorIp: () => '::1' }));

const { createAuthRoutes } = await import('../routes/authRoutes.js');
const { errorHandler } = await import('../middleware/index.js');
const { updateProfile } = await import('./authController.js');

let server: Server;
let origin: string;

beforeAll(async () => {
  const runtime = {
    features: { signup: true },
    switchedOff: new Set(),
    urls: { publicUrl: 'https://books.example.com' }
  } as unknown as Runtime;
  const app = express();
  app.locals.runtime = runtime;
  app.use(express.json());
  app.use('/api/auth', createAuthRoutes(runtime));
  app.use(errorHandler);
  server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(() => { server.close(); });
beforeEach(() => {
  vi.clearAllMocks();
  vi.unstubAllEnvs();
});

/** The shared test setup stubs `fetch`, so this speaks HTTP directly. */
const send = (url: string, method: string, body = ''): Promise<{ status: number; text: string }> =>
  new Promise((resolve, reject) => {
    const req = httpRequest(url, {
      method,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, response => {
      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(chunk as Buffer));
      response.on('end', () => resolve({ status: response.statusCode ?? 0, text: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end(body);
  });

const post = (path: string, body: object) =>
  send(`${origin}/api/auth${path}`, 'POST', JSON.stringify(body));

const ada = { id: 3, name: 'Ada <b>', email: 'ada@example.com' };

describe('POST /forgot-password', () => {
  it('emails a link to this installation and never returns the token', async () => {
    // It used to hand the token back under NODE_ENV=development, the default in
    // .env.example: anyone could reset any account whose address they knew.
    vi.stubEnv('NODE_ENV', 'development');
    authService.getUserByEmail.mockResolvedValue(ada);

    const response = await post('/forgot-password', { email: ada.email });

    expect(response.status).toBe(200);
    expect(response.text).not.toContain('reset-token');
    await vi.waitFor(() => expect(emailService.sendEmail).toHaveBeenCalled());
    const message = emailService.sendEmail.mock.calls[0]![0];
    expect(message.to).toBe(ada.email);
    expect(message.text).toContain('https://books.example.com/reset-password?token=reset-token');
    expect(message.html).not.toContain('<b>');
  });

  it('answers an unknown address the same way and sends nothing', async () => {
    authService.getUserByEmail.mockResolvedValue(ada);
    const known = await post('/forgot-password', { email: ada.email });
    await vi.waitFor(() => expect(emailService.sendEmail).toHaveBeenCalled());
    vi.clearAllMocks();
    authService.getUserByEmail.mockResolvedValue(null);

    const unknown = await post('/forgot-password', { email: 'nobody@example.com' });

    expect(unknown).toEqual(known);
    await vi.waitFor(() => expect(authService.getUserByEmail).toHaveBeenCalled());
    expect(emailService.sendEmail).not.toHaveBeenCalled();
  });

  it('says so when this install cannot send email', async () => {
    emailService.getStatus.mockResolvedValueOnce({ canSendEmails: false });

    const response = await post('/forgot-password', { email: ada.email });

    expect(response.status).toBe(400);
    expect(response.text).toContain('administrator');
  });
});

describe('POST /resend-verification', () => {
  const unverified = { ...ada, email_verified: 0 };

  it('emails a fresh link to an unverified account', async () => {
    authService.getUserByEmail.mockResolvedValue(unverified);

    const response = await post('/resend-verification', { email: ada.email });

    expect(response.status).toBe(200);
    expect(response.text).not.toContain('verify-token');
    await vi.waitFor(() => expect(emailService.sendEmail).toHaveBeenCalled());
    expect(emailService.sendEmail.mock.calls[0]![0].text)
      .toContain('https://books.example.com/verify-email?token=verify-token');
  });

  it.each([
    ['an unknown address', null],
    ['a verified account', { ...ada, email_verified: 1 }]
  ])('answers %s the same way and sends nothing', async (_case, account) => {
    authService.getUserByEmail.mockResolvedValue(unverified);
    const sent = await post('/resend-verification', { email: ada.email });
    await vi.waitFor(() => expect(emailService.sendEmail).toHaveBeenCalled());
    vi.clearAllMocks();
    authService.getUserByEmail.mockResolvedValue(account);

    const other = await post('/resend-verification', { email: ada.email });

    expect(other).toEqual(sent);
    await vi.waitFor(() => expect(authService.getUserByEmail).toHaveBeenCalled());
    expect(emailService.sendEmail).not.toHaveBeenCalled();
  });

  it('says so when this install cannot send email', async () => {
    emailService.getStatus.mockResolvedValueOnce({ canSendEmails: false });

    const response = await post('/resend-verification', { email: ada.email });

    expect(response.status).toBe(400);
    expect(response.text).toContain('administrator');
  });
});

describe('POST /register', () => {
  const account = { name: 'Ada', email: 'ada@example.com', password: 'Correct-Horse-Battery-9!' };

  it('emails a verification link when verification is required', async () => {
    authService.isEmailVerificationRequired.mockResolvedValueOnce(true);

    expect(await post('/register', account)).toMatchObject({ status: 201 });

    await vi.waitFor(() => expect(emailService.sendEmail).toHaveBeenCalled());
    expect(emailService.sendEmail.mock.calls[0]![0].text)
      .toContain('https://books.example.com/verify-email?token=verify-token');
  });

  it('sends nothing when it is not', async () => {
    expect((await post('/register', account)).status).toBe(201);
    expect(emailService.sendEmail).not.toHaveBeenCalled();
  });
});

describe('changing your email address', () => {
  const change = async () => {
    const res = { json: vi.fn() };
    const next = vi.fn();
    await updateProfile(
      {
        user: { ...ada, email_verified: 1 },
        body: { email: 'new@example.com' },
        app: { locals: { runtime: { urls: { publicUrl: 'https://books.example.com' } } } }
      } as never,
      res as never,
      next
    );
    return next;
  };

  it('has the new address verified when verification is required', async () => {
    authService.isEmailVerificationRequired.mockResolvedValueOnce(true);

    await change();

    expect(authService.updateUserProfile).toHaveBeenCalledWith(3, { email: 'new@example.com', email_verified: 0 });
    await vi.waitFor(() => expect(emailService.sendEmail).toHaveBeenCalled());
    expect(emailService.sendEmail.mock.calls[0]![0].to).toBe('new@example.com');
  });

  it('refuses when the new address could not be sent a link', async () => {
    authService.isEmailVerificationRequired.mockResolvedValueOnce(true);
    emailService.getStatus.mockResolvedValueOnce({ canSendEmails: false });

    const next = await change();

    expect(next).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('administrator') }));
    expect(authService.updateUserProfile).not.toHaveBeenCalled();
  });

  it('leaves verification alone when it is not required', async () => {
    await change();

    expect(authService.updateUserProfile).toHaveBeenCalledWith(3, { email: 'new@example.com' });
    expect(emailService.sendEmail).not.toHaveBeenCalled();
  });
});
