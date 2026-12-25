// Setup routes for Slimbooks — bootstraps the first administrator.

import { Router } from 'express';
import { getSetupStatus, completeSetup } from '../controllers/setupController.js';
import { createLoginRateLimit } from '../middleware/index.js';

const router: Router = Router();

router.get('/status', getSetupStatus);
// Wrong codes only, so the code cannot be guessed and a rejected password
// does not use up the tries.
router.post('/', createLoginRateLimit(undefined, undefined, status => status === 403), completeSetup);

export default router;
