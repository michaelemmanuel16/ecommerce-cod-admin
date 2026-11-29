import { Router } from 'express';
import * as controller from '../controllers/aiActionController';
import { authenticate } from '../middleware/auth';
import { tenantRateLimiter } from '../middleware/tenantRateLimiter';

const router = Router();

router.use(authenticate);
router.use(tenantRateLimiter);

// M12-T11: a person decides the AI actions that wait in the Inbox. The permission cell of each action's tool is checked in the service (403).
router.get('/', controller.list);
router.post('/confirm-all', controller.confirmAll);
router.post('/:id/confirm', controller.confirm);
router.post('/:id/reject', controller.reject);

export default router;
