// Reads the project's .env into the environment, without replacing anything
// already set. Imported first by the server and by every operator tool, so they
// all see the same configuration.
//
// This module imports nothing from the project but paths, so it loads standalone.

import dotenv from 'dotenv';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findProjectRoot } from './paths.js';

export const loadEnvFile = (startDir: string): void => {
  dotenv.config({ path: join(findProjectRoot(startDir), '.env'), quiet: true });
};

loadEnvFile(dirname(fileURLToPath(import.meta.url)));
