/**
 * The MCP tool `orders_update_status` with `collectedAmount` (Logiswift reconciliation): it changes the order's money, so it runs only
 * after a confirm. An Admin agent proposes (the preview says what changes) and the confirm applies it; a key whose role has the status
 * switch free (the Legacy role) is held for a confirm too, while its plain status moves still run at once; the amount is refused for
 * any status but delivered.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import { prismaBase } from '../../utils/prisma';
import '../../tools';
import { runTool } from '../../tools/registry';
import { confirm } from '../../services/aiActionService';
import { createTwoTenants, TwoTenants } from './helpers/twoTenants';
import { adminAgentContext, legacyContext, runConfirmed } from './helpers/directWrite';

let pair: TwoTenants;
const A = () => pair.a.id;

/** A COD order of the tenant: out for delivery with the tenant's delivery agent, one 200 line x 2 = 400. */
async function newOrder() {
  const base = await prismaBase.order.findUniqueOrThrow({ where: { id: pair.a.ids.order } });
  const order = await prismaBase.order.create({
    data: {
      customerId: base.customerId, status: 'out_for_delivery', subtotal: 400, shippingCost: 0, totalAmount: 400, codAmount: 400,
      deliveryAgentId: pair.a.users.deliveryAgent.id, deliveryAddress: 'x', deliveryState: 'Greater Accra', deliveryArea: 'Accra', tenantId: A(),
    },
  });
  return order.id;
}

beforeAll(async () => {
  pair = await createTwoTenants('mcpcollected');
}, 30000);

afterAll(async () => {
  await pair.cleanup();
  await prismaBase.$disconnect();
});

describe('orders_update_status collectedAmount', () => {
  it('an Admin agent proposes it with the change in words; the confirm brings the order to the collected amount', async () => {
    const id = await newOrder();
    const ctx = await adminAgentContext(A());
    const res = await runTool('orders_update_status', { orderId: id, status: 'delivered', deliveryDate: '2026-12-05', collectedAmount: 200 }, ctx);
    expect(res.status).toBe('proposed');
    const summary = (res as any).preview.summary as string;
    expect(summary).toMatch(/partner collected/);
    expect(summary).toMatch(/200/);
    expect(summary).toMatch(/discount/);
    // Proposed means nothing was written
    expect(Number((await prismaBase.order.findUniqueOrThrow({ where: { id } })).codAmount)).toBe(400);

    const done = await runConfirmed('orders_update_status', { orderId: id, status: 'delivered', deliveryDate: '2026-12-05', collectedAmount: 200, notes: 'Logiswift T1' }, A());
    expect(done.status).toBe('ok');
    const order = await prismaBase.order.findUniqueOrThrow({ where: { id } });
    expect(order.status).toBe('delivered');
    expect(Number(order.codAmount)).toBe(200);
    expect(Number(order.discount)).toBe(200);
  });

  it('a key with the status switch free (Legacy role) is held for a confirm, and the order is left as it was', async () => {
    const id = await newOrder();
    const res = await runTool('orders_update_status', { orderId: id, status: 'delivered', collectedAmount: 200 }, await legacyContext(A()));
    expect(res.status).toBe('proposed');
    const order = await prismaBase.order.findUniqueOrThrow({ where: { id } });
    expect(order.status).toBe('out_for_delivery');
    expect(Number(order.codAmount)).toBe(400);
  });

  it('the same key still moves the status with no amount, as before', async () => {
    const id = await newOrder();
    const res = await runTool('orders_update_status', { orderId: id, status: 'delivered', deliveryDate: '2026-12-05' }, await legacyContext(A()));
    expect(res.status).toBe('ok');
  });

  it('a higher amount that is not whole units is proposed, 0 is refused up front, and so is a status but delivered', async () => {
    const id = await newOrder();
    const ctx = await adminAgentContext(A());
    const odd = await runTool('orders_update_status', { orderId: id, status: 'delivered', collectedAmount: 450 }, ctx);
    expect(odd.status).toBe('proposed');
    const zero = await runTool('orders_update_status', { orderId: id, status: 'delivered', collectedAmount: 0 }, ctx);
    expect(zero.status).toBe('error');
    expect((zero as any).error).toMatch(/above 0/);
    const wrong = await runTool('orders_update_status', { orderId: id, status: 'returned', collectedAmount: 200 }, ctx);
    expect(wrong.status).toBe('error');
    expect((wrong as any).error).toMatch(/only be sent with a move to delivered/);
  });
});

describe('stale key of a collected-amount proposal', () => {
  it('an edit of the order money after the proposal makes the confirm stale; the order is not changed', async () => {
    const id = await newOrder();
    const ctx = await adminAgentContext(A());
    const res = await runTool('orders_update_status', { orderId: id, status: 'delivered', collectedAmount: 200 }, ctx);
    expect(res.status).toBe('proposed');
    // The total changes before the confirm (a raw write, as an edit would)
    await prismaBase.order.update({ where: { id }, data: { totalAmount: 380, codAmount: 380 } });
    const done = await confirm(A(), (res as any).actionId, { id: ctx.actorId, channel: 'mcp' });
    expect(done.status).not.toBe('done');
    const order = await prismaBase.order.findUniqueOrThrow({ where: { id } });
    expect(order.status).toBe('out_for_delivery');
    expect(Number(order.codAmount)).toBe(380);
  });

  it('a plain status proposal keeps its old key (money untouched by other edits)', async () => {
    const id = await newOrder();
    const ctx = await adminAgentContext(A());
    const res = await runTool('orders_update_status', { orderId: id, status: 'delivered' }, ctx);
    await prismaBase.order.update({ where: { id }, data: { totalAmount: 380, codAmount: 380 } });
    const done = await confirm(A(), (res as any).actionId, { id: ctx.actorId, channel: 'mcp' });
    expect(done.status).toBe('done');
  });
});
