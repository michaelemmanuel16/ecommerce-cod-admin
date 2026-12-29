/**
 * M12-T15 /qa (API side): a write tool refuses a value its database column cannot hold with a plain message at the input check, never
 * the generic "The tool failed" (an Int column overflow) and never a silent 0 (a money value out of range was read as nothing).
 * Walks the live registry, so the table below must name every write tool that takes an id, a count or money (a missing row fails).
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import { listTools, runTool } from '../../tools/registry';
import '../../tools';
import { prismaBase } from '../../utils/prisma';
import { clearAuthCache, disconnectPrisma } from '../../mcp/auth';
import { createTwoTenants, TwoTenants } from './helpers/twoTenants';
import { agentOf } from './helpers/aiAgent';

const INT32_OVER = 2147483648;
const OVER_MONEY = '99999999999999999999';
const due = new Date(Date.now() + 86_400_000).toISOString();

/** A valid input for each write tool, and the fields that hold an id, a count or money. */
const TABLE: Record<string, { valid: Record<string, unknown>; ids?: string[]; counts?: string[]; money?: string[] }> = {
  // orders_update_status is on the Legacy MCP role: its input schema is pinned by toolContract (R6), so it is reported in M12-T15, not changed.
  orders_update_status: { valid: { orderId: 1, status: 'confirmed' } },
  order_update: { valid: { orderId: 1, notes: 'a' }, ids: ['orderId'], money: ['discount', 'totalAmount'] },
  order_assign: { valid: { orderId: 1, customerRepId: 2 }, ids: ['orderId', 'customerRepId', 'deliveryAgentId'] },
  comment_add: { valid: { subjectType: 'order', subjectId: 1, body: 'a' }, ids: ['subjectId', 'parentId'] },
  reminder_create: { valid: { note: 'a', dueAt: due, assignedToId: 1 }, ids: ['assignedToId', 'subjectId'] },
  expense_add: { valid: { category: 'Software', amount: 1, description: 'a', expenseDate: '2026-11-29' } },
  stock_adjust: { valid: { locationId: 1, productId: 1, newQuantity: 5, reason: 'damaged' }, ids: ['locationId', 'productId'], counts: ['newQuantity'] },
  stock_transfer: { valid: { productId: 1, quantity: 1, fromLocationId: 1, toLocationId: 2 }, ids: ['productId', 'fromLocationId', 'toLocationId'], counts: ['quantity'] },
  stock_allocate: { valid: { productId: 1, quantity: 1, fromLocationId: 1, toLocationId: 2 }, ids: ['productId', 'fromLocationId', 'toLocationId'], counts: ['quantity'] },
  shipment_create: { valid: { productId: 1, quantity: 5, unitCost: 1 }, ids: ['productId'], counts: ['quantity'], money: ['unitCost', 'shippingCost', 'customsDuties', 'otherCosts'] },
  shipment_receive: { valid: { shipmentId: 1, locationId: 1, receivedAt: '2026-11-29', quantityCounted: 5, countSource: 'own_count' }, ids: ['shipmentId', 'locationId'], counts: ['quantityCounted'] },
  collection_verify: { valid: { collectionId: 1 }, ids: ['collectionId'] },
  deposit_create: { valid: { partnerId: 1, amount: 5, depositMethod: 'cash', referenceNumber: 'r' }, ids: ['partnerId'] },
  // partner_payout_record has its own M5 schema (partnerId and each line's orderId); it is reported, not changed, in M12-T15.
  partner_payout_record: { valid: { partnerId: 1, payoutDate: '2026-11-29', payoutAmount: 5, reference: 'r', lines: [{ externalOrderRef: '1', expAmount: 5 }] } },
  partner_payout_line_link: { valid: { partnerId: 1, reference: 'r', externalOrderRef: '1', orderId: 1 }, ids: ['partnerId', 'orderId'] },
  ai_action_confirm: { valid: { actionId: '00000000-0000-4000-8000-000000000000' } },
  ai_action_reject: { valid: { actionId: '00000000-0000-4000-8000-000000000000' } },
};

const writes = listTools().filter((t) => t.kind === 'write');
const parse = (name: string, input: unknown) => listTools().find((t) => t.name === name)!.input.safeParse(input);
const cases = (pick: 'ids' | 'counts' | 'money') =>
  Object.entries(TABLE).flatMap(([tool, c]) => (c[pick] ?? []).map((field) => [tool, field] as const));

describe('M12-T15: bounds on write tool input', () => {
  it('the table names every write tool (a new write tool needs a row)', () => {
    expect(writes.map((t) => t.name).sort()).toEqual(Object.keys(TABLE).sort());
  });

  it.each(Object.keys(TABLE))('%s: the valid input parses', (tool) => {
    expect(parse(tool, TABLE[tool].valid).success).toBe(true);
  });

  it.each(cases('ids'))('%s: %s above the database Int range is refused at the input check', (tool, field) => {
    const res = parse(tool, { ...TABLE[tool].valid, [field]: INT32_OVER });
    expect(res.success).toBe(false);
    // plain text for the caller, not an exception later
    if (!res.success) expect(res.error.issues[0].path.join('.')).toBe(field);
  });

  it.each(cases('counts'))('%s: %s above the Int range is refused (not proposed, then failed at the confirm)', (tool, field) => {
    expect(parse(tool, { ...TABLE[tool].valid, [field]: INT32_OVER }).success).toBe(false);
  });

  it.each(cases('money'))('%s: %s out of the money range is refused (not read as 0)', (tool, field) => {
    expect(parse(tool, { ...TABLE[tool].valid, [field]: OVER_MONEY }).success).toBe(false);
    expect(parse(tool, { ...TABLE[tool].valid, [field]: 1e21 }).success).toBe(false);
    expect(parse(tool, { ...TABLE[tool].valid, [field]: '12.50' }).success).toBe(true);
  });
});

/** A text field with a null character (U+0000) cannot be stored in the database: refuse it with a plain message, not "The tool failed". */
describe('M12-T15: a null character in text', () => {
  let pair: TwoTenants;
  beforeAll(async () => { pair = await createTwoTenants('qainput'); });
  afterAll(async () => { await pair.cleanup(); clearAuthCache(); await disconnectPrisma(); await prismaBase.$disconnect(); });

  const NUL = 'a\u0000b';
  const TEXT_CASES: Array<[string, Record<string, unknown>]> = [
    ['order_update', { orderId: 1, notes: NUL }],
    ['comment_add', { subjectType: 'order', subjectId: 1, body: NUL }],
    ['reminder_create', { note: NUL, dueAt: due, assignedToId: 1 }],
    ['expense_add', { category: 'Software', amount: 1, description: NUL, expenseDate: '2026-11-29' }],
    ['deposit_create', { partnerId: 1, amount: 5, depositMethod: 'cash', referenceNumber: NUL }],
    ['orders_update_status', { orderId: 1, status: 'confirmed', notes: NUL }],
  ];

  it.each(TEXT_CASES)('%s: refused as invalid input, nothing saved', async (tool, input) => {
    const who = await agentOf(pair.a.id, { slug: `nul-${tool}`, roleName: 'Admin' });
    const res = await runTool(tool as never, input, who.ctx);
    expect(res.status).toBe('invalid');
    expect((res as { error: string }).error).toMatch(/null character/i);
    expect(await prismaBase.aiAction.count({ where: { tenantId: pair.a.id, proposerId: who.userId as number } })).toBe(0);
  });
});
