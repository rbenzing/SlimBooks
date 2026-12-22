// Configuration management for Slimbooks server
// Centralizes all environment variables and app settings with TypeScript type safety

import dotenv from 'dotenv';
import { fileURLToPath } from 'url';
import { dirname, join } from 'path';
import { existsSync, readFileSync } from 'fs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

/**
 * The project root, found by walking up to the directory holding package.json.
 *
 * A fixed relative path cannot work here: this module sits at `server/config`
 * when run by tsx and at `server/dist/config` once compiled, so `../..` means
 * the project root in development and the `server` directory in production.
 *
 * That difference was not cosmetic. `.env` was loaded from `../../.env`, so a
 * compiled deployment — which is what `npm start` runs — read no environment
 * file at all and silently fell back to every default in this file, including
 * a JWT signing secret whose literal value is published in this repository.
 * Nothing reported it: the guard in validateConfig only rejects the default
 * secret when NODE_ENV is 'production', and NODE_ENV comes from the same file
 * that was never read.
 */
const findProjectRoot = (): string => {
  let directory = __dirname;

  for (let level = 0; level < 5; level += 1) {
    if (existsSync(join(directory, 'package.json'))) {
      return directory;
    }
    directory = dirname(directory);
  }

  // Nothing found: fall back to the old assumption rather than throwing at
  // import time, and let validateConfig report what is missing.
  return join(__dirname, '..', '..');
};

const projectRoot = findProjectRoot();

// Load environment variables from project root
dotenv.config({ path: join(projectRoot, '.env') });

/**
 * The application version, read from package.json.
 *
 * One source of truth: the version was previously written out by hand in three
 * places — here, the health endpoint and the seed data — while package.json
 * said something different again, so "which version is running" had four
 * possible answers.
 */
const readPackageVersion = (): string => {
  try {
    const parsed = JSON.parse(
      readFileSync(join(projectRoot, 'package.json'), 'utf8')
    ) as { version?: string };

    if (parsed.version) return parsed.version;
  } catch (error) {
    console.warn('Could not read version from package.json:', (error as Error).message);
  }

  return '0.0.0';
};

export const APP_VERSION = readPackageVersion();

/**
 * Server configuration interface
 */
export interface ServerConfig {
  port: number;
  host: string;
  nodeEnv: string;
  isDevelopment: boolean;
  isProduction: boolean;
  corsOrigin: string;
  corsCredentials: boolean;
  maxFileSize: number;
  uploadPath: string;
  enableDebugEndpoints: boolean;
  enableSampleData: boolean;
  rateLimiting: {
    windowMs: number;
    maxRequests: number;
    loginWindowMs: number;
    loginMaxRequests: number;
  };
}

/**
 * Database configuration interface
 */
export interface DatabaseConfig {
  dbPath: string;
  backupPath: string;
  timeout: number;
  verbose: ((message: string) => void) | null;
  pragmas: {
    foreign_keys: string;
    journal_mode: string;
  };
}

/**
 * Authentication configuration interface
 */
export interface AuthConfig {
  jwtSecret: string;
  jwtRefreshSecret: string;
  sessionSecret: string;
  accessTokenExpiry: number;
  refreshTokenExpiry: number;
  emailTokenExpiry: number;
  passwordResetExpiry: number;
  bcryptRounds: number;
  maxLoginAttempts: number;
  lockoutDuration: number;
  requireEmailVerification: boolean;
}

/**
 * Email configuration interface
 */
export interface EmailConfig {
  smtp: {
    host: string | undefined;
    port: number;
    secure: boolean;
    auth: {
      user: string | undefined;
      pass: string | undefined;
    };
  };
  from: string;
  templates: {
    verification: {
      subject: string;
      from: string;
    };
    passwordReset: {
      subject: string;
      from: string;
    };
  };
  isConfigured: boolean;
}

/**
 * Stripe configuration interface
 */
export interface StripeConfig {
  secretKey: string | undefined;
  publishableKey: string | undefined;
  webhookSecret: string | undefined;
  currency: string;
  isConfigured: boolean;
}

/**
 * Application configuration interface
 */
export interface AppConfig {
  name: string;
  version: string;
  description: string;
  defaultAdmin: {
    email: string;
    name: string;
    role: string;
  };
}

/**
 * Logging configuration interface
 */
/**
 * Logging configuration.
 *
 * Logs go to stdout and nowhere else, which is what every supported host
 * expects. There are deliberately no file paths here: the four that used to be
 * declared were read by nothing, and advertising them told an operator to
 * provision a log directory the application never wrote to.
 */
export interface LoggingConfig {
  level: string;
  enableRequestLogging: boolean;
  enableErrorLogging: boolean;
}

/**
 * Validation configuration interface
 */
export interface ValidationConfig {
  password: {
    minLength: number;
    maxLength: number;
    requireUppercase: boolean;
    requireLowercase: boolean;
    requireNumbers: boolean;
    requireSpecialChars: boolean;
  };
  allowedMimeTypes: string[];
  maxFieldLengths: {
    name: number;
    email: number;
    description: number;
    notes: number;
  };
}

/**
 * Complete application configuration interface
 */
export interface AppConfigComplete {
  server: ServerConfig;
  database: DatabaseConfig;
  auth: AuthConfig;
  email: EmailConfig;
  stripe: StripeConfig;
  app: AppConfig;
  logging: LoggingConfig;
  validation: ValidationConfig;
}

/**
 * Server configuration
 */
export const serverConfig: ServerConfig = {
  port: parseInt(process.env.PORT || '3002'),
  host: process.env.HOST || '0.0.0.0',
  nodeEnv: process.env.NODE_ENV || 'development',
  isDevelopment: process.env.NODE_ENV === 'development',
  isProduction: process.env.NODE_ENV === 'production',

  // CORS configuration
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:8080',
  corsCredentials: process.env.CORS_CREDENTIALS === 'true',

  // File upload configuration
  maxFileSize: parseInt(process.env.MAX_FILE_SIZE || '10485760'), // 10MB default
  uploadPath: process.env.UPLOAD_PATH || 'uploads',

  // Security configuration
  enableDebugEndpoints: process.env.ENABLE_DEBUG_ENDPOINTS === 'true',
  enableSampleData: process.env.ENABLE_SAMPLE_DATA === 'true',

  // Rate limiting configuration
  rateLimiting: {
    windowMs: parseInt(process.env.RATE_LIMIT_WINDOW_MS || '900000'), // 15 minutes
    maxRequests: parseInt(process.env.RATE_LIMIT_MAX_REQUESTS || '1000'), // requests per window
    loginWindowMs: parseInt(process.env.LOGIN_RATE_LIMIT_WINDOW_MS || '900000'),
    loginMaxRequests: parseInt(process.env.LOGIN_RATE_LIMIT_MAX_ATTEMPTS || '5') // login attempts per window
  }
};

/**
 * Database configuration
 */
export const databaseConfig: DatabaseConfig = {
  // Database file path (relative to project root)
  dbPath: process.env.DB_PATH || 'data/slimbooks.db',
  backupPath: process.env.DB_BACKUP_PATH || 'data/backups',

  // Connection settings
  timeout: 5000,
  verbose: serverConfig.isDevelopment ? console.log : null,

  // SQLite pragmas
  pragmas: {
    foreign_keys: 'ON',
    journal_mode: 'WAL'
  }
};

/**
 * Authentication configuration
 */
/**
 * The placeholders an unset secret falls back to.
 *
 * They exist only to be recognised: `validateConfig()` refuses to start on any
 * of them, so a process that reaches request handling is never signing with one.
 * Declared here rather than inline so the fallback and the check cannot drift —
 * a placeholder the check no longer recognises is a silently forgeable install.
 */
const DEFAULT_JWT_SECRET = 'your-secret-key-change-in-production';
const DEFAULT_JWT_REFRESH_SECRET = 'your-refresh-secret-change-in-production';
const DEFAULT_SESSION_SECRET = 'your-session-secret-change-in-production';

export const PUBLISHED_DEFAULT_SECRETS: ReadonlySet<string> = new Set([
  DEFAULT_JWT_SECRET,
  DEFAULT_JWT_REFRESH_SECRET,
  DEFAULT_SESSION_SECRET
]);

export const authConfig: AuthConfig = {
  // JWT configuration
  jwtSecret: process.env.JWT_SECRET || DEFAULT_JWT_SECRET,
  jwtRefreshSecret: process.env.JWT_REFRESH_SECRET || DEFAULT_JWT_REFRESH_SECRET,
  sessionSecret: process.env.SESSION_SECRET || DEFAULT_SESSION_SECRET,

  // Token expiration (in milliseconds)
  accessTokenExpiry: parseInt(process.env.ACCESS_TOKEN_EXPIRY || '7200000'), // 2 hours
  refreshTokenExpiry: parseInt(process.env.REFRESH_TOKEN_EXPIRY || '604800000'), // 7 days
  emailTokenExpiry: parseInt(process.env.EMAIL_TOKEN_EXPIRY || '86400000'), // 24 hours
  passwordResetExpiry: parseInt(process.env.PASSWORD_RESET_EXPIRY || '3600000'), // 1 hour

  // Password hashing
  bcryptRounds: parseInt(process.env.BCRYPT_ROUNDS || '12'),

  // Account lockout settings
  maxLoginAttempts: parseInt(process.env.MAX_FAILED_LOGIN_ATTEMPTS || '5'),
  lockoutDuration: parseInt(process.env.ACCOUNT_LOCKOUT_DURATION || '1800000'), // 30 minutes

  // Email verification
  requireEmailVerification: process.env.REQUIRE_EMAIL_VERIFICATION === 'true'
};

/**
 * Email configuration
 */
export const emailConfig: EmailConfig = {
  smtp: {
    host: process.env.SMTP_HOST,
    port: parseInt(process.env.SMTP_PORT || '587'),
    secure: process.env.SMTP_SECURE === 'true',
    auth: {
      user: process.env.SMTP_USER,
      pass: process.env.SMTP_PASS
    }
  },

  // Email settings
  from: process.env.EMAIL_FROM || 'noreply@slimbooks.app',

  // Email templates
  templates: {
    verification: {
      subject: 'Verify your email address',
      from: process.env.EMAIL_FROM || 'noreply@slimbooks.app'
    },
    passwordReset: {
      subject: 'Reset your password',
      from: process.env.EMAIL_FROM || 'noreply@slimbooks.app'
    }
  },

  // Check if email is configured
  isConfigured: !!(process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS)
};

/**
 * Stripe configuration (for payment processing)
 */
export const stripeConfig: StripeConfig = {
  secretKey: process.env.STRIPE_SECRET_KEY,
  publishableKey: process.env.STRIPE_PUBLISHABLE_KEY,
  webhookSecret: process.env.STRIPE_WEBHOOK_SECRET,

  // Default currency
  currency: process.env.DEFAULT_CURRENCY || 'usd',

  // Check if Stripe is configured
  isConfigured: !!(process.env.STRIPE_SECRET_KEY && process.env.STRIPE_PUBLISHABLE_KEY)
};

/**
 * Application metadata
 */
export const appConfig: AppConfig = {
  name: 'Slimbooks',
  version: APP_VERSION,
  description: 'Simple invoicing and expense tracking application',
  
  // Default admin user credentials
  defaultAdmin: {
    email: 'admin@slimbooks.app',
    name: 'Administrator',
    role: 'admin'
  }
};

/**
 * Logging configuration
 */
export const loggingConfig: LoggingConfig = {
  level: process.env.LOG_LEVEL || (serverConfig.isDevelopment ? 'debug' : 'info'),
  enableRequestLogging: true,
  enableErrorLogging: true
};

/**
 * Validation configuration
 */
export const validationConfig: ValidationConfig = {
  // Password requirements
  password: {
    minLength: 8,
    maxLength: 128,
    requireUppercase: false,
    requireLowercase: false,
    requireNumbers: false,
    requireSpecialChars: false
  },
  
  // File upload restrictions
  allowedMimeTypes: [
    'application/octet-stream',
    'application/x-sqlite3',
    'application/vnd.sqlite3'
  ],
  
  // Input length limits
  maxFieldLengths: {
    name: 100,
    email: 255,
    description: 1000,
    notes: 2000
  }
};

/**
 * Get all configuration as a single object
 * @returns Complete configuration object
 */
export const getAllConfig = (): AppConfigComplete => ({
  server: serverConfig,
  database: databaseConfig,
  auth: authConfig,
  email: emailConfig,
  stripe: stripeConfig,
  app: appConfig,
  logging: loggingConfig,
  validation: validationConfig
});

/**
 * Validate required environment variables
 * @throws {Error} If required environment variables are missing
 */
export const validateConfig = (): void => {
  // Every signing secret, not just the access-token one: a published refresh or
  // session secret is the same forgery as a published JWT secret.
  //
  // This refuses in EVERY environment, not only production. The previous
  // version checked `isProduction`, and `.env.example` — the file it tells
  // operators to copy — ships NODE_ENV=development, so the common install
  // signed tokens with a secret published in this repository and said nothing.
  //
  // It also has to compare the resolved value rather than filter on "is the
  // variable absent". The previous version collected the offending names and
  // then dropped any whose variable was *set*, so setting a secret to the
  // published default passed the check that existed to catch exactly that.
  // JWT_SECRET signs every session and every public-invoice link, so it must be
  // present and must not be the placeholder.
  //
  // The other two are checked only for the placeholder, not for presence.
  // Nothing reads them today, so demanding them would turn a working install
  // into a failed boot over a variable that signs nothing — but if a value is
  // explicitly set to the published placeholder, that is worth refusing before
  // someone wires it up.
  const unsafeSecrets: string[] = [];

  if (!process.env.JWT_SECRET || PUBLISHED_DEFAULT_SECRETS.has(authConfig.jwtSecret)) {
    unsafeSecrets.push('JWT_SECRET');
  }

  for (const [name, raw] of [
    ['JWT_REFRESH_SECRET', process.env.JWT_REFRESH_SECRET],
    ['SESSION_SECRET', process.env.SESSION_SECRET]
  ] as const) {
    if (raw && PUBLISHED_DEFAULT_SECRETS.has(raw)) {
      unsafeSecrets.push(name);
    }
  }

  if (unsafeSecrets.length > 0) {
    const names = unsafeSecrets.join(', ');

    throw new Error(
      `Refusing to start: ${names} ${unsafeSecrets.length === 1 ? 'is' : 'are'} unset or still set ` +
      `to a placeholder published in this repository, so anyone could mint a valid session. ` +
      `Generate one with: node -e "console.log(require('crypto').randomBytes(64).toString('base64'))"`
    );
  }

  // Log configuration status in a concise format
  const services: string[] = [];
  if (emailConfig.isConfigured) services.push('Email');
  if (stripeConfig.isConfigured) services.push('Stripe');

  console.log(`✅ Config validated | Services: ${services.length > 0 ? services.join(', ') : 'None'} | Email verification: ${authConfig.requireEmailVerification ? 'On' : 'Off'}`);
};

// Export default configuration
const config: AppConfigComplete = {
  server: serverConfig,
  database: databaseConfig,
  auth: authConfig,
  email: emailConfig,
  stripe: stripeConfig,
  app: appConfig,
  logging: loggingConfig,
  validation: validationConfig
};

export default config;