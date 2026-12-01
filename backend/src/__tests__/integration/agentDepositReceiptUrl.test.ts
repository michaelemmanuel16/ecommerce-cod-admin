/**
 * Pre-launch A2: an agent deposit with a slip link from R2 (https) is stored. The old database check
 * valid_receipt_url only allowed /uploads/ paths, so an R2 link made POST /api/agent-reconciliation/deposits return 500.
 * The route check isUploadedFileUrl stays the strict guard: a javascript: or foreign link is a 400.
 * Needs a database migrated to the newest migration.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { createTenant, mkUser, deleteTenantRows } from './helpers/twoTenants';
import { bearer } from './helpers/superAdminToken';

jest.setTimeout(120_000);

const R2 = 'https://img.test';
let tenantId: string;
let agent: { id: number; token: string };
let seq = 0;

const post = (receiptUrl?: string) =>
  request(app)
    .post('/api/agent-reconciliation/deposits')
    .set(bearer(agent.token))
    .send({ amount: 10, depositMethod: 'bank_transfer', referenceNumber: `ref-${Date.now()}-${seq++}`, ...(receiptUrl ? { receiptUrl } : {}) });

describe('agent deposit receipt link', () => {
  const prevR2 = process.env.R2_PUBLIC_URL;

  beforeAll(async () => {
    process.env.R2_PUBLIC_URL = R2;
    tenantId = (await createTenant('Deposit slip')).id;
    agent = await mkUser(tenantId, 'slipagent', 'delivery_agent');
    await prismaBase.agentBalance.create({ data: { agentId: agent.id, tenantId, totalCollected: 1000, currentBalance: 1000 } });
  });

  afterAll(async () => {
    if (prevR2 === undefined) delete process.env.R2_PUBLIC_URL;
    else process.env.R2_PUBLIC_URL = prevR2;
    await deleteTenantRows([tenantId]);
  });

  it('stores an R2 slip link (201)', async () => {
    const url = `${R2}/deposits/${tenantId}/slip-1761500000000-123456789.jpg`;
    const res = await post(url);
    expect(res.status).toBe(201);
    const row = await prismaBase.agentDeposit.findUnique({ where: { id: res.body.id } });
    expect(row?.receiptUrl).toBe(url);
  });

  it('still stores a local /uploads/ slip (201)', async () => {
    const url = '/uploads/slip-1761500000000-123456789.jpg';
    const res = await post(url);
    expect(res.status).toBe(201);
    const row = await prismaBase.agentDeposit.findUnique({ where: { id: res.body.id } });
    expect(row?.receiptUrl).toBe(url);
  });

  it('refuses a javascript: link and a foreign https link (400)', async () => {
    expect((await post('javascript:alert(1)')).status).toBe(400);
    expect((await post('https://evil.example/slip.png')).status).toBe(400);
  });

  it('the database check allows https and still refuses other schemes', async () => {
    const base = { tenantId, agentId: agent.id, amount: 1, depositMethod: 'cash' as const };
    await expect(prismaBase.agentDeposit.create({ data: { ...base, referenceNumber: `db-${Date.now()}-a`, receiptUrl: 'javascript:alert(1)' } })).rejects.toThrow();
    await expect(prismaBase.agentDeposit.create({ data: { ...base, referenceNumber: `db-${Date.now()}-b`, receiptUrl: 'http://x.example/a.png' } })).rejects.toThrow();
  });

  it('the service refuses a foreign link too, so any caller is safe (400)', async () => {
    const service = (await import('../../services/agentReconciliationService')).default;
    await expect(service.createDeposit(agent.id, 1, 'cash', `svc-${Date.now()}`, undefined, 'https://evil.example/slip.png')).rejects.toMatchObject({ statusCode: 400 });
  });
});
