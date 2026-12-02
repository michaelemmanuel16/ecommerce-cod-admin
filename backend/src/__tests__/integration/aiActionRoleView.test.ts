/**
 * M12-T11b: the role view the role screen draws its "Needs confirm" toggles from. The server is the source: the view carries the
 * role's `confirmFreeTools`, the switch keys that stay locked (`confirmLocked`, from the tools' money and destructive flags) and
 * `adminAgent` (no toggles). Also the refusals of PUT /api/roles/:id/confirm-free and "turned off for a tool -> the next call runs at once".
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { runTool } from '../../tools/registry';
import '../../tools';
import { clearAuthCache, disconnectPrisma } from '../../mcp/auth';
import { bearer, superAdminToken } from './helpers/superAdminToken';
import { createTwoTenants, TwoTenants } from './helpers/twoTenants';
import { agentOf, contextOfKey } from './helpers/aiAgent';

jest.setTimeout(90_000);

let pair: TwoTenants;
let ownerToken: string;
let roleId: number;

const put = (id: number, tools: unknown, token = ownerToken) => request(app).put(`/api/roles/${id}/confirm-free`).set(bearer(token)).send({ tools });
const overview = async () => (await request(app).get('/api/roles/overview').set(bearer(ownerToken))).body.roles as any[];

beforeAll(async () => {
  pair = await createTwoTenants('airole');
  ownerToken = await superAdminToken(pair.a.id, pair.a.slug);
  const res = await request(app).post('/api/roles').set(bearer(ownerToken)).send({ name: 'Confirm view role', copyToolsFromRoleId: pair.a.ids.adminRole });
  expect(res.status).toBe(201);
  roleId = res.body.role.id;
}, 90_000);

afterAll(async () => {
  clearAuthCache();
  await pair.cleanup();
  await disconnectPrisma();
  await prismaBase.$disconnect();
});

describe('role view', () => {
  it('carries confirmFreeTools, the locked switch keys and adminAgent for every role, on the overview and on one role', async () => {
    const roles = await overview();
    const byName = (n: string) => roles.find((r) => r.name === n);
    for (const r of roles) {
      expect(Array.isArray(r.confirmFreeTools)).toBe(true);
      expect(Array.isArray(r.confirmLocked)).toBe(true);
    }
    // The locked keys come from the tools' money and destructive flags: the payout switch holds partner_payout_record (money)
    expect(byName('Owner').confirmLocked).toEqual(expect.arrayContaining(['record_payout']));
    // M12-T15 (F1): order_update can change the total, so its switch (edit_orders) is locked; the status switch is not
    expect(byName('Owner').confirmLocked).toEqual(expect.arrayContaining(['edit_orders']));
    expect(byName('Owner').confirmLocked).not.toContain('update_order_status');
    // A switch that holds no money or destructive tool is not locked
    expect(byName('Owner').confirmLocked).not.toContain('comment_add');
    expect(byName('Call rep').confirmFreeTools).toEqual(expect.arrayContaining(['comment_add', 'reminder_create']));
    expect(byName('Owner').adminAgent).toBe(true);
    expect(byName('Admin').adminAgent).toBe(true);
    for (const n of ['Manager', 'Call rep', 'Marketing', 'Stock keeper', 'Finance clerk', 'Delivery']) expect(byName(n).adminAgent).toBe(false);

    const one = await request(app).get(`/api/roles/${roleId}`).set(bearer(ownerToken));
    expect(one.status).toBe(200);
    // D10: a new role starts with the three defaults
    expect(one.body.role).toMatchObject({ confirmFreeTools: ['comment_add', 'reminder_create', 'update_order_status'], adminAgent: false });
    expect(one.body.role.confirmLocked).toEqual(expect.arrayContaining(['record_payout']));
  });

  it('a custom role with base role admin is not an Admin agent in the view', async () => {
    expect((await overview()).find((r) => r.id === roleId).adminAgent).toBe(false);
  });
});

describe('PUT /api/roles/:id/confirm-free', () => {
  it('refuses a money switch with LOCKED_TOOL (400), the Admin role with ADMIN_ROLE_LOCKED, and saves nothing', async () => {
    const money = await put(roleId, ['record_payout']);
    expect(money.status).toBe(400);
    expect(money.body.code).toBe('LOCKED_TOOL');
    const admin = await put(pair.a.ids.adminRole, ['update_order_status']);
    expect(admin.status).toBe(400);
    expect(admin.body.code).toBe('ADMIN_ROLE_LOCKED');
    expect((await prismaBase.role.findUniqueOrThrow({ where: { id: roleId } })).confirmFreeTools).toEqual(['comment_add', 'reminder_create', 'update_order_status']);
    expect((await prismaBase.role.findUniqueOrThrow({ where: { id: pair.a.ids.adminRole } })).confirmFreeTools).toEqual([]);
  });

  it('turning "Needs confirm" off for a switch makes the next call of a key of the role run at once, and the view shows it', async () => {
    const { key } = await agentOf(pair.a.id, { slug: 'airole-k', roleId });
    const call = async () => runTool('comment_add', { subjectType: 'order', subjectId: pair.a.ids.order, body: 'confirm-free check' }, await contextOfKey(pair.a.id, key));
    // D10: the role starts with comment_add free; the toggle turned back on (the key removed) makes it propose
    expect((await call()).status).toBe('ok');
    expect((await put(roleId, [])).status).toBe(200);
    expect((await call()).status).toBe('proposed');

    // The edit switch cannot be turned off on a custom role (order_update can change the total)
    const locked = await put(roleId, ['edit_orders']);
    expect(locked.status).toBe(400);
    expect(locked.body.code).toBe('LOCKED_TOOL');

    const res = await put(roleId, ['comment_add']);
    expect(res.status).toBe(200);
    expect(res.body.confirmFreeTools).toEqual(['comment_add']);
    expect((await request(app).get(`/api/roles/${roleId}`).set(bearer(ownerToken))).body.role.confirmFreeTools).toEqual(['comment_add']);
    expect((await call()).status).toBe('ok');

    // And back on: the next call proposes again
    await put(roleId, []);
    expect((await call()).status).toBe('proposed');
  });

  it('the status switch can be turned off (saved and shown), but not together with the locked edit switch', async () => {
    const ok = await put(roleId, ['update_order_status']);
    expect(ok.status).toBe(200);
    expect(ok.body.confirmFreeTools).toEqual(['update_order_status']);
    expect((await request(app).get(`/api/roles/${roleId}`).set(bearer(ownerToken))).body.role.confirmFreeTools).toEqual(['update_order_status']);
    const mixed = await put(roleId, ['update_order_status', 'edit_orders']);
    expect(mixed.status).toBe(400);
    expect(mixed.body.code).toBe('LOCKED_TOOL');
    await put(roleId, []);
  });
});
