import { Router, Response, NextFunction } from 'express';
import * as controller from '../controllers/conversationController';
import { authenticate, requireRole } from '../middleware/auth';
import { AuthRequest } from '../types';
import { tenantRateLimiter } from '../middleware/tenantRateLimiter';
import { requestTimeout } from '../middleware/requestTimeout';
import { chatImageUpload, handleChatImageErrors } from '../config/multer';
import { enterTenant } from '../utils/tenantContext';

const router = Router();

router.use(authenticate);
router.use(tenantRateLimiter);

// Owner, admin and manager see all conversations; a rep sees their own (checked in the service)
router.use(requireRole('super_admin', 'admin', 'manager', 'sales_rep'));
router.get('/', controller.list);
router.get('/whatsapp-status', controller.whatsappStatus);
router.get('/for-order/:orderId', controller.forOrder);
router.post('/start', controller.start);
router.get('/:id', controller.one);
router.get('/:id/messages', controller.messages);
router.get('/:id/messages/:messageId/media', controller.media);
// A photo is uploaded to Meta and then sent: longer than the 30 s of the other requests
// The upload parser finishes outside the store's context when the file comes in several parts: enter it again
const sameTenant = (req: AuthRequest, _res: Response, next: NextFunction) => (req.user?.tenantId ? enterTenant(req.user.tenantId, next) : next());
router.post('/:id/reply', requestTimeout(90_000), chatImageUpload.single('image'), handleChatImageErrors, sameTenant, controller.reply);
router.patch('/:id', controller.patch);

export default router;
