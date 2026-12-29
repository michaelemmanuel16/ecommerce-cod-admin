import { Router } from 'express';
import { authenticate, requireResourcePermission, requireRole } from '../middleware/auth';
import { tenantRateLimiter } from '../middleware/tenantRateLimiter';
import * as controller from '../controllers/partnerSettlementController';

const router = Router();

router.use(authenticate);
router.use(tenantRateLimiter);

// F-906: an outside agent records a payout with a key that holds the payout permission (decision O7)
router.post('/', requireResourcePermission('payouts', 'create'), controller.record);
// F-908: the manual form; the same permission, a path of its own (before any /:id route)
router.post('/manual/preview', requireResourcePermission('payouts', 'create'), controller.previewManual);
router.post('/manual', requireResourcePermission('payouts', 'create'), controller.recordManual);

// Link a saved payout line to its order: the owner and admins only, and they need the payout permission too
const canLink = [requireRole('super_admin', 'admin'), requireResourcePermission('payouts', 'create')];
router.get('/lines/:lineId(\\d+)', ...canLink, controller.line);
router.post('/lines/:lineId(\\d+)/link/preview', ...canLink, controller.previewLink);
router.post('/lines/:lineId(\\d+)/link', ...canLink, controller.link);

export default router;
