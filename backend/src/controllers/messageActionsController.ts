import { z } from 'zod';
import { NextFunction, Response } from 'express';
import { AuthRequest } from '../types';
import { AppError } from '../middleware/errorHandler';
import { hasPermission } from '../services/permissionService';
import { retryMessage, resendAsSms } from '../services/messaging/messageActions';

const idOf = (req: AuthRequest): number => {
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id <= 0) throw new AppError('Message not found', 404, 'MESSAGE_NOT_FOUND');
  return id;
};

const retryBody = z.object({
  to: z.string().trim().regex(/^\+?\d{9,15}$/, 'Enter a phone number with 9 to 15 digits, for example 233241110000').optional(),
  saveAsAlternate: z.boolean().optional(),
});

/** POST /api/messages/:id/retry { to?, saveAsAlternate? }: `to` sends it to another number */
export const retry = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const body = retryBody.safeParse(req.body ?? {});
    if (!body.success) throw new AppError(body.error.issues[0].message, 400, 'VALIDATION_ERROR');
    const result = await retryMessage(idOf(req), { id: req.user!.id, role: req.user!.role }, {
      ...body.data,
      canEditCustomer: body.data.to ? await hasPermission(req.user!, 'customers', 'update') : false,
    });
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
};

/** POST /api/messages/:id/resend-sms */
export const resendSms = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const result = await resendAsSms(idOf(req), { id: req.user!.id, role: req.user!.role });
    res.status(201).json(result);
  } catch (error) {
    next(error);
  }
};
