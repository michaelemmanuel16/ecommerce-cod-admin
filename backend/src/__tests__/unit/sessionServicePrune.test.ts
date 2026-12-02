import { describe, it, expect, beforeEach, jest } from '@jest/globals';

const deleteMany = jest.fn<(...a: any[]) => Promise<any>>();
const create = jest.fn<(...a: any[]) => Promise<any>>();
const findMany = jest.fn<(...a: any[]) => Promise<any>>();
jest.mock('../../utils/prisma', () => ({
  __esModule: true,
  default: { userSession: { deleteMany: (...a: any[]) => deleteMany(...a), create: (...a: any[]) => create(...a), findMany: (...a: any[]) => findMany(...a) } },
  prismaBase: {},
}));
const warn = jest.fn();
jest.mock('../../utils/logger', () => ({ __esModule: true, default: { warn: (...a: any[]) => warn(...a), info: jest.fn(), error: jest.fn(), debug: jest.fn() } }));

import { sessionService } from '../../services/sessionService';

describe('sessionService: a failed prune never blocks', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret';
    process.env.JWT_REFRESH_SECRET = process.env.JWT_REFRESH_SECRET || 'test-refresh-secret';
    deleteMany.mockRejectedValue(new Error('db down'));
  });

  it('start() still creates the session and returns tokens, and logs a warning', async () => {
    create.mockResolvedValue({ id: 5 });
    const out = await sessionService.start({ id: 1, email: 'a@b.c', role: 'admin', tenantId: 't' }, { ip: '1.1.1.1', userAgent: 'x' });
    expect(out.session.id).toBe(5);
    expect(out.accessToken).toBeTruthy();
    expect(out.refreshToken).toBeTruthy();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('list() still returns the sessions, and logs a warning', async () => {
    findMany.mockResolvedValue([{ id: 2, deviceLabel: 'd', ip: null, lastSeenAt: new Date(), createdAt: new Date() }]);
    const rows = await sessionService.list(1, 2);
    expect(rows).toHaveLength(1);
    expect(rows[0].current).toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});
