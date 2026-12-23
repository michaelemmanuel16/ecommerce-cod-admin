import { Response, NextFunction } from 'express';
import { AuthRequest } from '../types';
import { enterTenant } from '../utils/tenantContext';

// The upload parser finishes outside the store's context when the file comes in several parts: enter it again
export const sameTenant = (req: AuthRequest, _res: Response, next: NextFunction) => (req.user?.tenantId ? enterTenant(req.user.tenantId, next) : next());
