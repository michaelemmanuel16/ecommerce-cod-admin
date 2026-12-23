import { Router } from 'express';
import * as controller from '../controllers/conversationController';
import { authenticate, requireRole } from '../middleware/auth';
import { tenantRateLimiter } from '../middleware/tenantRateLimiter';
import { requestTimeout } from '../middleware/requestTimeout';
import { chatFileUpload, handleChatFileErrors } from '../config/multer';
import { sameTenant } from '../middleware/sameTenant';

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
// A file is uploaded to Meta and then sent: longer than the 30 s of the other requests
router.post('/:id/reply', requestTimeout(90_000), chatFileUpload, handleChatFileErrors, sameTenant, controller.reply);
router.patch('/:id', controller.patch);

export default router;
