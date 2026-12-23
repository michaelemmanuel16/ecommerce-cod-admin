import { Response } from 'express';
import { Readable, Transform } from 'stream';
import { pipeline } from 'stream/promises';
import logger from '../utils/logger';
import { AuthRequest } from '../types';
import { AppError } from '../middleware/errorHandler';
import { formatIssues } from '../tools/shared';
import { conversationFileReplySchema, conversationListSchema, conversationPatchSchema, conversationReplySchema, conversationStartSchema } from '../validators/conversationSchema';
import * as conversations from '../services/messaging/conversationService';
import { MEDIA_RULES, noun, safeFilename, sendKindOf } from '../services/messaging/media';

const actorOf = (req: AuthRequest): conversations.Actor => {
  if (!req.user?.tenantId) throw new AppError('This account has no conversations', 403);
  return { id: req.user.id, role: req.user.role as conversations.Actor['role'], tenantId: req.user.tenantId };
};
const idOf = (req: AuthRequest): number => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) throw new AppError('Conversation not found', 404, 'CONVERSATION_NOT_FOUND');
  return id;
};

/** GET /api/conversations */
export const list = async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = conversationListSchema.safeParse(req.query);
  if (!parsed.success) throw new AppError(formatIssues(parsed.error), 400);
  res.json(await conversations.listConversations(actorOf(req), parsed.data));
};

/** GET /api/conversations/:id/messages */
export const messages = async (req: AuthRequest, res: Response): Promise<void> => {
  res.json(await conversations.getThread(idOf(req), actorOf(req)));
};

/** POST /api/conversations/:id/reply */
export const reply = async (req: AuthRequest, res: Response): Promise<void> => {
  if (req.file) {
    const kind = sendKindOf(req.file.mimetype)!; // the upload filter let only these through
    if (req.body?.templateId !== undefined || req.body?.variables !== undefined) {
      throw new AppError(`Send a ${noun(kind)} or a template, not both`, 400, 'PHOTO_WITH_TEMPLATE');
    }
    const fields = conversationFileReplySchema.safeParse(req.body ?? {});
    if (!fields.success) throw new AppError(formatIssues(fields.error), 400);
    const media = { kind, buffer: req.file.buffer, mimeType: req.file.mimetype, filename: kind === 'document' ? safeFilename(req.file.originalname, req.file.mimetype) : req.file.originalname };
    res.status(201).json(await conversations.replyToConversation(idOf(req), actorOf(req), { ...fields.data, media }));
    return;
  }
  const parsed = conversationReplySchema.safeParse(req.body ?? {});
  if (!parsed.success) throw new AppError(formatIssues(parsed.error), 400);
  res.status(201).json(await conversations.replyToConversation(idOf(req), actorOf(req), parsed.data));
};

/** GET /api/conversations/:id/messages/:messageId/media: streamed from Meta, never stored. */
export const media = async (req: AuthRequest, res: Response): Promise<void> => {
  const messageId = Number(req.params.messageId);
  if (!Number.isInteger(messageId) || messageId <= 0) throw new AppError('This message has no photo', 404, 'MEDIA_NOT_FOUND');
  const file = await conversations.getMessageMedia(idOf(req), messageId, actorOf(req));
  const body = Readable.fromWeb(file.body as Parameters<typeof Readable.fromWeb>[0]);
  // The request timeout may have answered while Meta was slow
  if (res.headersSent) {
    body.destroy();
    return;
  }
  // A document is saved, never shown in the page
  if (file.kind === 'document') res.attachment(safeFilename(file.filename, file.mimeType));
  res.set({ 'Content-Type': file.mimeType, 'Cache-Control': 'private, max-age=3600', 'X-Content-Type-Options': 'nosniff' });
  let size = 0;
  const cap = new Transform({
    transform(chunk, _encoding, done) {
      size += chunk.length;
      done(size > file.maxBytes ? new Error('media over the size limit') : null, chunk);
    },
  });
  try {
    // A video or a document takes longer on a slow line than a photo
    await pipeline(body, cap, res, { signal: AbortSignal.timeout(file.maxBytes > MEDIA_RULES.image.maxBytes ? 300_000 : 60_000) });
  } catch (error: any) {
    // The headers are out: the connection is cut, and the screen shows "could not load"
    logger.warn('WhatsApp media stream stopped', { messageId, error: error.message });
  }
};

/** PATCH /api/conversations/:id */
export const patch = async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = conversationPatchSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw new AppError(formatIssues(parsed.error), 400);
  res.json(await conversations.updateConversation(idOf(req), actorOf(req), parsed.data));
};

/** GET /api/conversations/for-order/:orderId */
export const forOrder = async (req: AuthRequest, res: Response): Promise<void> => {
  const orderId = Number(req.params.orderId);
  if (!Number.isInteger(orderId) || orderId <= 0) throw new AppError('Invalid order ID', 400, 'INVALID_ORDER_ID');
  res.json(await conversations.conversationForOrder(orderId, actorOf(req)));
};

/** POST /api/conversations/start */
export const start = async (req: AuthRequest, res: Response): Promise<void> => {
  const parsed = conversationStartSchema.safeParse(req.body ?? {});
  if (!parsed.success) throw new AppError(formatIssues(parsed.error), 400);
  res.status(201).json(await conversations.startOrderConversation(actorOf(req), parsed.data));
};

/** GET /api/conversations/whatsapp-status */
export const whatsappStatus = async (req: AuthRequest, res: Response): Promise<void> => {
  actorOf(req);
  res.json(await conversations.whatsappStatus());
};

/** GET /api/conversations/:id */
export const one = async (req: AuthRequest, res: Response): Promise<void> => {
  res.json(await conversations.getConversation(idOf(req), actorOf(req)));
};
