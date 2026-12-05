import { Response, NextFunction } from 'express';
import { AuthRequest } from '../types';
import { adminService } from '../services/adminService';
import { AppError } from '../middleware/errorHandler';

const ACTIVE_FILTER = { true: true, false: false, all: 'all' } as const;

export const getSystemConfig = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const config = await adminService.getSystemConfig(req.user);
    res.json(config);
  } catch (error) {
    next(error);
  }
};

export const getPublicConfig = async (_req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const config = await adminService.getPublicConfig();
    res.json(config);
  } catch (error) {
    next(error);
  }
};

// Public form config: the tenant comes from ?tenant=<slug> or ?form=<form slug>, never from a default.
export const getPublicConfigBySlug = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined);
    const config = await adminService.getPublicConfigBySlug({ tenant: str(req.query.tenant), form: str(req.query.form) });
    res.set('Cache-Control', 'public, max-age=60');
    res.json(config);
  } catch (error) {
    next(error);
  }
};

export const updateSystemConfig = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const config = await adminService.updateSystemConfig(req.user!, req.body);
    res.json(config);
  } catch (error) {
    next(error);
  }
};

export const getOperationsSettings = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const settings = await adminService.getOperationsSettings(req.user);
    res.json(settings);
  } catch (error) {
    next(error);
  }
};

export const updateOperationsSettings = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const settings = await adminService.updateOperationsSettings(req.user!, req.body);
    res.json(settings);
  } catch (error) {
    next(error);
  }
};

export const getRolePermissions = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const permissions = await adminService.getRolePermissions(req.user!);
    res.json(permissions);
  } catch (error) {
    next(error);
  }
};

export const updateRolePermissions = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    // The save drops cached access and tells the holders' browsers (rolePermissionService.saveGrid)
    const saved = await adminService.updateRolePermissions(req.user!, req.body);
    res.json(saved);
  } catch (error) {
    next(error);
  }
};

export const getAllUsers = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const page = parseInt(req.query.page as string) || 1;
    const limit = parseInt(req.query.limit as string) || 20;
    const role = req.query.role as any;
    const isActive = ACTIVE_FILTER[req.query.isActive as keyof typeof ACTIVE_FILTER];

    // `includeCompanies=true`: a 3PL (kind company) is a delivery partner too; the staff lists leave it out
    const includeCompanies = req.query.includeCompanies === 'true';

    const result = await adminService.getAllUsers(req.user!, page, limit, role, isActive, includeCompanies);
    res.json(result);
  } catch (error) {
    next(error);
  }
};

/** M6-T06: a person is invited (POST /api/staff/invite), never created with a password. */
export const createUser = async (_req: AuthRequest, _res: Response, next: NextFunction): Promise<void> => {
  next(new AppError('Creating a user with a password is gone. Invite the person instead: POST /api/staff/invite.', 410, 'USE_INVITE'));
};

export const updateUser = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const userId = parseInt(req.params.id);
    const user = await adminService.updateUser(req.user!, userId, req.body);
    res.json(user);
  } catch (error) {
    next(error);
  }
};

export const resetUserPassword = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const userId = parseInt(req.params.id);
    const { password } = req.body;

    if (!password || password.length < 8) {
      res.status(400).json({ error: 'Password must be at least 8 characters' });
      return;
    }

    await adminService.resetUserPassword(req.user!, userId, password);
    res.json({ message: 'Password reset successfully' });
  } catch (error) {
    next(error);
  }
};

export const deleteUser = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const userId = parseInt(req.params.id);

    // Prevent self-deactivation (can still be handled in service, but good to have here too)
    if (userId === req.user?.id) {
      res.status(403).json({ error: 'Cannot deactivate your own account' });
      return;
    }

    await adminService.deleteUser(req.user!, userId);
    res.json({ message: 'User deactivated successfully' });
  } catch (error) {
    next(error);
  }
};

export const permanentlyDeleteUser = async (req: AuthRequest, res: Response, next: NextFunction): Promise<void> => {
  try {
    const userId = parseInt(req.params.id);

    if (userId === req.user?.id) {
      res.status(403).json({ error: 'Cannot delete your own account' });
      return;
    }

    await adminService.permanentlyDeleteUser(req.user!, userId);
    res.json({ message: 'User permanently deleted' });
  } catch (error) {
    next(error);
  }
};
