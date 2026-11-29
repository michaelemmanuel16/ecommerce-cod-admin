import { z } from 'zod';
import { ACTION_STATUSES } from '../services/aiActionService';

/** GET /api/ai-actions?status&limit */
export const aiActionListQuerySchema = z.object({
  status: z.enum(ACTION_STATUSES as [string, ...string[]], { message: `Status must be one of: ${ACTION_STATUSES.join(', ')}` }).default('proposed'),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/** POST /api/ai-actions/:id/reject */
export const aiActionRejectSchema = z.object({ reason: z.string().trim().max(500).optional() }).strict();

export const aiActionIdSchema = z.string().uuid({ message: 'Invalid action ID' });
