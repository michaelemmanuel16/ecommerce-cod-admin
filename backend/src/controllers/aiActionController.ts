import { AiActionStatus } from '@prisma/client';
import { AuthRequest } from '../types';
import { AppError } from '../middleware/errorHandler';
import { handler, parse } from './helpers';
import { aiActionIdSchema, aiActionListQuerySchema, aiActionRejectSchema } from '../validators/aiActionSchema';
import * as app from '../services/aiActionAppService';

const tenantOf = (req: AuthRequest): string => {
  if (!req.user?.tenantId) throw new AppError('This account has no AI actions', 403);
  return req.user.tenantId;
};
const personOf = (req: AuthRequest): app.Person => ({ id: req.user!.id, role: req.user!.role });
const idOf = (req: AuthRequest) => parse(aiActionIdSchema, req.params.id);

/** GET /api/ai-actions?status&limit: the tenant's actions the person may decide, oldest first when proposed. */
export const list = handler(async (req, res) => {
  const q = parse(aiActionListQuerySchema, req.query, 'query');
  res.json({ actions: await app.listForPerson(tenantOf(req), personOf(req), { status: q.status as AiActionStatus, limit: q.limit }) });
});

/** POST /api/ai-actions/:id/confirm: needs the tool's permission cell (403). Returns done or failed with the reason. */
export const confirm = handler(async (req, res) => {
  res.json(await app.confirmOne(tenantOf(req), personOf(req), idOf(req)));
});

/** POST /api/ai-actions/:id/reject { reason? } */
export const reject = handler(async (req, res) => {
  const { reason } = parse(aiActionRejectSchema, req.body ?? {});
  res.json(await app.rejectOne(tenantOf(req), personOf(req), idOf(req), reason));
});

/** POST /api/ai-actions/confirm-all: at most 50 per request; { done, failed, remaining }. */
export const confirmAll = handler(async (req, res) => {
  res.json(await app.confirmAll(tenantOf(req), personOf(req)));
});
