import { NextFunction, Request, Response, Router } from 'express';
import { contactLimiter } from '../middleware/rateLimiter';
import { AppError } from '../middleware/errorHandler';
import { sendContactEmail } from '../services/emailService';
import { contactSchema } from '../validators/contactSchema';
import { formatIssues } from '../tools/shared';
import logger from '../utils/logger';

/**
 * Public, unauthenticated landing-page contact form, mounted at /api/public/contact.
 * Writes nothing to the database: it sends one email to the support inbox with Reply-To set to the visitor.
 */
const router = Router();

router.post('/', contactLimiter, async (req: Request, res: Response, next: NextFunction) => {
  const parsed = contactSchema.safeParse(req.body ?? {});
  if (!parsed.success) return next(new AppError(formatIssues(parsed.error), 400));
  const { website, ...contact } = parsed.data;
  // Honeypot: a bot filled the hidden field. Answer as if it worked and send nothing.
  if (website && website.trim() !== '') return res.json({ ok: true });
  try {
    await sendContactEmail(contact);
    return res.json({ ok: true });
  } catch (error: any) {
    // No message body and no visitor email in the log.
    logger.warn('Contact form email could not be sent', { error: error?.message });
    return res.status(502).json({ message: 'Could not send' });
  }
});

export default router;
