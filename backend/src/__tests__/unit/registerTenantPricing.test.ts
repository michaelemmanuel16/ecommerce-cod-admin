import { describe, it, expect, beforeEach, jest } from '@jest/globals';

jest.mock('../../utils/jwt', () => ({
  generateAccessToken: jest.fn(() => 'access'),
  generateRefreshToken: jest.fn(() => 'refresh'),
  verifyRefreshToken: jest.fn(),
}));

// The seed gives the first user the Owner role and signup fails if it throws; the seed has its own integration tests.
jest.mock('../../services/tenantDefaultsService', () => ({ seedTenantDefaults: jest.fn(async () => ({})) }));

import { prismaMock } from '../mocks/prisma.mock';
import { registerTenant } from '../../controllers/authController';
import { generateAccessToken, generateRefreshToken } from '../../utils/jwt';
import { seedTenantDefaults } from '../../services/tenantDefaultsService';

function mockRes() {
  const res: any = {};
  res.json = jest.fn(() => res);
  res.status = jest.fn(() => res);
  res.cookie = jest.fn(() => res);
  return res;
}
const next = jest.fn();

describe('registerTenant — pricing-first plan selection (MAN-61)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    // The session service hashes the refresh token, so the mocks must return strings
    (generateAccessToken as any).mockReturnValue('access');
    (generateRefreshToken as any).mockReturnValue('refresh');
    (prismaMock.$transaction as any).mockImplementation(async (cb: any) => cb(prismaMock));
    (prismaMock.user.findUnique as any).mockResolvedValue(null); // email free
    (prismaMock.tenant.findUnique as any).mockResolvedValue(null); // slug free
    (prismaMock.tenant.create as any).mockImplementation(async (args: any) => ({
      id: 'T1', name: args.data.name, slug: args.data.slug,
    }));
    (prismaMock.user.create as any).mockResolvedValue({
      id: 1, email: 'a@b.c', firstName: 'A', lastName: 'B', role: 'super_admin', tenantId: 'T1', preferences: {},
    });
    (prismaMock.user.update as any).mockResolvedValue({ id: 1 });
    (prismaMock.userSession.create as any).mockResolvedValue({ id: 's1' });
  });

  const baseBody = { companyName: 'Acme', adminEmail: 'a@b.c', adminPassword: 'pw', adminName: 'A B' };

  it.each(['starter', 'growth', 'scale'])('registering with planName=%s starts a 7-day trial on that plan', async (name) => {
    (prismaMock.plan.findFirst as any).mockResolvedValue({ id: `plan-${name}`, name, isActive: true });

    const req: any = { body: { ...baseBody, planName: name } };
    const res = mockRes();
    const before = Date.now();
    await registerTenant(req, res, next);
    const after = Date.now();

    expect(next).not.toHaveBeenCalled();
    expect(seedTenantDefaults).toHaveBeenCalledWith('T1', 1);
    const createArg = (prismaMock.tenant.create as any).mock.calls[0][0];
    expect(createArg.data.currentPlanId).toBe(`plan-${name}`);
    expect(createArg.data.subscriptionStatus).toBe('trialing');
    const sevenDays = 7 * 24 * 60 * 60 * 1000;
    expect(createArg.data.trialEndsAt.getTime()).toBeGreaterThanOrEqual(before + sevenDays);
    expect(createArg.data.trialEndsAt.getTime()).toBeLessThanOrEqual(after + sevenDays);
    expect(res.status).toHaveBeenCalledWith(201);
  });

  it('accepts planId as an alias for the plan name', async () => {
    (prismaMock.plan.findFirst as any).mockResolvedValue({ id: 'plan-scale', name: 'scale', isActive: true });
    const req: any = { body: { ...baseBody, planId: 'scale' } };
    await registerTenant(req, mockRes(), next);
    const createArg = (prismaMock.tenant.create as any).mock.calls[0][0];
    expect(createArg.data.currentPlanId).toBe('plan-scale');
    expect(createArg.data.subscriptionStatus).toBe('trialing');
  });

  it('rejects a non-self-serve plan (e.g. enterprise) with 400', async () => {
    (prismaMock.plan.findFirst as any).mockResolvedValue({ id: 'plan-ent', name: 'enterprise', isActive: true });
    const req: any = { body: { ...baseBody, planName: 'enterprise' } };
    await registerTenant(req, mockRes(), next);
    expect(next).toHaveBeenCalledWith(expect.objectContaining({ statusCode: 400 }));
  });

  // Regression (F1, found by /qa 2026-06-21): a no-plan signup must NOT inherit the
  // schema default ('active'). It has to land `pending` so the enforcement sibling
  // (which locks pending/past_due/cancelled) can reach it — otherwise it would be a
  // permanent no-charge access hole. No plan row is bound; status is still pending.
  it('registering without a plan lands the tenant pending (never active) with no plan bound', async () => {
    const req: any = { body: { ...baseBody } };
    const res = mockRes();
    await registerTenant(req, res, next);

    expect(next).not.toHaveBeenCalled();
    expect(prismaMock.plan.findFirst).not.toHaveBeenCalled();
    const createArg = (prismaMock.tenant.create as any).mock.calls[0][0];
    expect(createArg.data.currentPlanId).toBeUndefined();
    expect(createArg.data.trialEndsAt).toBeUndefined();
    expect(createArg.data.subscriptionStatus).toBe('pending');
    expect(createArg.data.subscriptionStatus).not.toBe('active');
    expect(res.status).toHaveBeenCalledWith(201);
  });
});
