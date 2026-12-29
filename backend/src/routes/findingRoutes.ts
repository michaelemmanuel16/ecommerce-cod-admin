import { Router } from 'express';
import { authenticate, requireResourcePermission } from '../middleware/auth';
import { tenantRateLimiter } from '../middleware/tenantRateLimiter';
import * as controller from '../controllers/findingController';

const router = Router();

router.use(authenticate);
router.use(tenantRateLimiter);

// F-909: view needs financial:view; assign, explain and write off need financial:update (a write-off is also owner-only, in the service)
router.get('/', requireResourcePermission('financial', 'view'), controller.list);
router.get('/items', requireResourcePermission('financial', 'view'), controller.items);
router.post('/payouts/:id(\\d+)/accept', requireResourcePermission('financial', 'update'), controller.acceptPayout);
// A ledger gap's order-level detail (read only): same permission as the list
router.get('/:id(\\d+)/detail', requireResourcePermission('financial', 'view'), controller.detail);
router.patch('/:id(\\d+)', requireResourcePermission('financial', 'update'), controller.update);

export default router;
