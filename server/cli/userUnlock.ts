// npm run user:unlock -- <email>
//
// Clears a failed-login lockout from the host, for when no administrator can
// sign in to do it from the Users screen.

import '../runtime/loadEnv.js';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveRuntime } from '../runtime/index.js';
import { initializeDatabase, closeDatabase } from '../database/index.js';
import { authService } from '../services/AuthService.js';
import { userService } from '../services/UserService.js';

const moduleDir = dirname(fileURLToPath(import.meta.url));

const main = async (): Promise<void> => {
  const email = process.argv[2];
  if (!email) throw new Error('Usage: npm run user:unlock -- <email>');

  await initializeDatabase(resolveRuntime(process.env, moduleDir));
  const user = await authService.getUserByEmail(email);
  if (!user) throw new Error(`No account uses ${email}`);

  await userService.unlockUser(user.id);
  await closeDatabase();
  console.log(`✓ Unlocked ${user.email}`);
};

main().catch((error: Error) => {
  console.error('❌ Unlock failed:', error.message);
  process.exit(1);
});
