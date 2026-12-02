/**
 * An Admin (base role 'admin') key can list and call `orders_update_status`: the base role holds the
 * `orders:update_status` cell. Since M12 (D8/R5) an Admin key proposes the change; it runs when `ai_action_confirm` is called. A tenant whose stored role permissions predate the cell gets it once from the backfill (grantAdminUpdateStatus); a normal seed leaves stored permissions alone.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import { prismaBase } from '../../utils/prisma';
import { allowedTools, runTool } from '../../tools/registry';
import '../../tools';
import { hasPermission } from '../../middleware/auth';
import { grantAdminUpdateStatus, seedTenantDefaults } from '../../services/tenantDefaultsService';
import { runInTenant } from '../../utils/tenantContext';
import { createTwoTenants, TwoTenants } from './helpers/twoTenants';
import { agentOf } from './helpers/aiAgent';
import { toolAuditRows } from './helpers/callTool';

let pair: TwoTenants;

beforeAll(async () => {
  pair = await createTwoTenants('adminupd');
  await prismaBase.order.update({ where: { id: pair.a.ids.order }, data: { status: 'confirmed' } });
}, 30000);

afterAll(async () => {
  await pair.cleanup();
  await prismaBase.$disconnect();
});

describe('Admin role and orders_update_status', () => {
  it('an Admin key (Owner tool list) lists the tool; its call is proposed, and ai_action_confirm then runs the change once', async () => {
    const { ctx } = await agentOf(pair.a.id, { slug: 'adminupd-owner', roleName: 'Owner' });
    const listed = await runInTenant(pair.a.id, () => allowedTools(ctx));
    expect(listed.map((t) => t.name)).toContain('orders_update_status');
    const statusOf = async () => (await prismaBase.order.findUniqueOrThrow({ where: { id: pair.a.ids.order } })).status;

    const res = await runTool('orders_update_status', { orderId: pair.a.ids.order, status: 'preparing' }, ctx);
    expect(res.status).toBe('proposed');
    const actionId = (res as Extract<typeof res, { status: 'proposed' }>).actionId;
    expect(await statusOf()).toBe('confirmed');

    const done = await runTool('ai_action_confirm', { actionId }, ctx);
    expect(done).toMatchObject({ status: 'ok', data: { actionId, status: 'done' } });
    expect(await statusOf()).toBe('preparing');
    const changed = (await toolAuditRows(pair.a.id, 'orders_update_status')).filter((r) => r.aiActionId === actionId && (r.metadata as any).status === 'ok');
    expect(changed).toHaveLength(1);
    expect(changed[0].before).toMatchObject({ status: 'confirmed' });
    expect(changed[0].after).toMatchObject({ status: 'preparing' });
  });

  it('the backfill adds the cell to older stored permissions once and removes nothing; a normal seed does not add it', async () => {
    const stored = { admin: { orders: ['view', 'update'], users: ['view'] }, manager: { orders: ['view'] } };
    await prismaBase.systemConfig.upsert({
      where: { tenantId: pair.b.id }, update: { rolePermissions: stored }, create: { timeZone: 'Africa/Accra', tenantId: pair.b.id, rolePermissions: stored },
    });
    const read = async () => (await prismaBase.systemConfig.findUniqueOrThrow({ where: { tenantId: pair.b.id } })).rolePermissions as any;

    await seedTenantDefaults(pair.b.id);
    expect(await read()).toEqual(stored);

    await grantAdminUpdateStatus(pair.b.id);
    const after = await read();
    expect(after.admin.orders).toEqual(['view', 'update', 'update_status']);
    expect(after.admin.users).toEqual(['view']);
    expect(after.manager).toEqual({ orders: ['view'] });

    await grantAdminUpdateStatus(pair.b.id);
    expect(await read()).toEqual(after);
    expect(await runInTenant(pair.b.id, () => hasPermission({ role: 'admin' }, 'orders', 'update_status'))).toBe(true);
  });
});
