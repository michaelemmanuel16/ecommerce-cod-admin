/**
 * M12-T01 (OV5): the backfill in the AiAction migration gives the roles an existing tenant already has their no-confirm defaults:
 * Legacy MCP the orders status switch, Call rep the comment and reminder switches. Other roles are left alone. Safe to run twice.
 * Also: AiAction has a required tenantId and is in the scoped list.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import { Prisma } from '@prisma/client';
import { prismaBase } from '../../utils/prisma';
import { TENANT_SCOPED_MODELS } from '../../utils/prismaExtensions';
import { createTenant, deleteTenantRows } from './helpers/twoTenants';
import { migrationStatements } from './helpers/migrationSql';
import { LEGACY_MCP_ROLE_NAME } from '../../config/defaultRoles';
import { gridOfRole, switchesOn } from '../../config/roleToolRules';

const NAME = '20261129130412_m12_ai_action';
// The schema statements (CREATE TYPE, CREATE TABLE ...) already ran with migrate deploy; only the backfill can run again.
const backfill = migrationStatements(NAME).filter((sql) => sql.startsWith('UPDATE'));
const run = async () => { for (const sql of backfill) await prismaBase.$executeRawUnsafe(sql); };

let tenantId: string;
const freeOf = async (name: string) => (await prismaBase.role.findFirstOrThrow({ where: { tenantId, name } })).confirmFreeTools;

beforeAll(async () => {
  tenantId = (await createTenant('AiActionBackfill')).id;
  await prismaBase.role.createMany({
    data: [
      { tenantId, name: LEGACY_MCP_ROLE_NAME, isSystem: true },
      { tenantId, name: 'Call rep', presetRole: 'sales_rep' },
      { tenantId, name: 'Owner', presetRole: 'super_admin' },
      { tenantId, name: 'Call rep copy', presetRole: 'sales_rep' },
    ],
  });
});

afterAll(async () => {
  await deleteTenantRows([tenantId]);
  await prismaBase.$disconnect();
});

describe('M12 migration backfill', () => {
  it('has two UPDATE statements', () => {
    expect(backfill).toHaveLength(2);
  });

  it('sets Legacy and Call rep, leaves other roles empty, and a second run changes nothing', async () => {
    expect(await freeOf('Call rep')).toEqual([]);
    await run();
    expect(await freeOf(LEGACY_MCP_ROLE_NAME)).toEqual(['update_order_status']);
    expect(await freeOf('Call rep')).toEqual(['comment_add', 'reminder_create']);
    expect(await freeOf('Owner')).toEqual([]);
    expect(await freeOf('Call rep copy')).toEqual([]);
    await run();
    expect(await freeOf('Call rep')).toEqual(['comment_add', 'reminder_create']);
  });
});

describe('AiAction model', () => {
  it('has a required tenantId and is in the scoped list', () => {
    const model = Prisma.dmmf.datamodel.models.find((m) => m.name === 'AiAction');
    expect(model?.fields.find((f) => f.name === 'tenantId')?.isRequired).toBe(true);
    expect(TENANT_SCOPED_MODELS.has('AiAction')).toBe(true);
  });
});

describe('M12-T15 migration: edit_orders switch split', () => {
  const split = migrationStatements('20261129160000_m12_split_edit_orders_switch');
  const runSplit = async () => { for (const sql of split) await prismaBase.$executeRawUnsafe(sql); };
  const OLD_GRID = { orders: ['view', 'update', 'update_status'] };
  let splitTenant: string;
  const toolsOf = async (name: string) => (await prismaBase.role.findFirstOrThrow({ where: { tenantId: splitTenant, name } })).tools;

  beforeAll(async () => {
    splitTenant = (await createTenant('AiActionSplit')).id;
    await prismaBase.role.createMany({
      data: [
        { tenantId: splitTenant, name: 'Had status switch', permissions: OLD_GRID, tools: ['view_orders', 'update_order_status'] },
        { tenantId: splitTenant, name: 'Already split', permissions: OLD_GRID, tools: ['update_order_status', 'edit_orders'] },
        { tenantId: splitTenant, name: 'No status switch', permissions: { orders: ['view'] }, tools: ['view_orders'] },
        { tenantId: splitTenant, name: 'No tools' },
        { tenantId: splitTenant, name: LEGACY_MCP_ROLE_NAME, isSystem: true, tools: ['orders_update_status', 'orders_search'] },
      ],
    });
  });

  afterAll(async () => { await deleteTenantRows([splitTenant]); });

  it('is one data statement', () => {
    expect(split).toHaveLength(1);
    expect(split[0].startsWith('UPDATE')).toBe(true);
  });

  it('adds edit_orders to a role with update_order_status only, once; the grid still grants orders:update and both switches read on', async () => {
    await runSplit();
    await runSplit();
    expect(await toolsOf('Had status switch')).toEqual(['view_orders', 'update_order_status', 'edit_orders']);
    expect(await toolsOf('Already split')).toEqual(['update_order_status', 'edit_orders']);
    expect(await toolsOf('No status switch')).toEqual(['view_orders']);
    expect(await toolsOf('No tools')).toBeNull();
    // The Legacy role stores registry tool names: untouched, and it never gets order_update
    expect(await toolsOf(LEGACY_MCP_ROLE_NAME)).toEqual(['orders_update_status', 'orders_search']);
    const role = await prismaBase.role.findFirstOrThrow({ where: { tenantId: splitTenant, name: 'Had status switch' } });
    const grid = gridOfRole({ permissions: role.permissions, presetRole: null, name: role.name }, {});
    expect(grid.orders).toEqual(expect.arrayContaining(['update', 'update_status']));
    expect(switchesOn(grid)).toEqual(expect.arrayContaining(['update_order_status', 'edit_orders']));
  });
});

describe('M12-T15 migration: D10 status no-confirm default (2026-11-30)', () => {
  const d10s = migrationStatements('20261130110000_m12_status_confirm_free');
  const runS = async () => { for (const sql of d10s) await prismaBase.$executeRawUnsafe(sql); };
  let sTenant: string;
  const freeOfS = async (name: string) => (await prismaBase.role.findFirstOrThrow({ where: { tenantId: sTenant, name } })).confirmFreeTools;

  beforeAll(async () => {
    sTenant = (await createTenant('AiActionD10s')).id;
    await prismaBase.role.createMany({
      data: [
        { tenantId: sTenant, name: 'Manager', presetRole: 'manager', confirmFreeTools: ['comment_add', 'reminder_create'] },
        { tenantId: sTenant, name: 'Custom empty', presetRole: 'manager' },
        { tenantId: sTenant, name: 'Custom with it', confirmFreeTools: ['update_order_status', 'comment_add'] },
        { tenantId: sTenant, name: 'Owner', presetRole: 'super_admin' },
        { tenantId: sTenant, name: 'Admin', presetRole: 'admin' },
        { tenantId: sTenant, name: LEGACY_MCP_ROLE_NAME, isSystem: true, confirmFreeTools: ['update_order_status'] },
      ],
    });
  });

  afterAll(async () => { await deleteTenantRows([sTenant]); });

  it('adds update_order_status once to each non-admin role and leaves Owner, Admin and Legacy alone', async () => {
    expect(d10s).toHaveLength(1);
    await runS();
    await runS();
    expect(await freeOfS('Manager')).toEqual(['comment_add', 'reminder_create', 'update_order_status']);
    expect(await freeOfS('Custom empty')).toEqual(['update_order_status']);
    expect(await freeOfS('Custom with it')).toEqual(['update_order_status', 'comment_add']);
    expect(await freeOfS('Owner')).toEqual([]);
    expect(await freeOfS('Admin')).toEqual([]);
    expect(await freeOfS(LEGACY_MCP_ROLE_NAME)).toEqual(['update_order_status']);
  });
});

describe('M12-T15 migration: D10 no-confirm defaults', () => {
  const d10 = migrationStatements('20261129170000_m12_confirm_free_defaults');
  const runD10 = async () => { for (const sql of d10) await prismaBase.$executeRawUnsafe(sql); };
  let d10Tenant: string;
  const freeOfD10 = async (name: string) => (await prismaBase.role.findFirstOrThrow({ where: { tenantId: d10Tenant, name } })).confirmFreeTools;

  beforeAll(async () => {
    d10Tenant = (await createTenant('AiActionD10')).id;
    await prismaBase.role.createMany({
      data: [
        { tenantId: d10Tenant, name: 'Manager', presetRole: 'manager' },
        { tenantId: d10Tenant, name: 'Custom with one', confirmFreeTools: ['comment_add'] },
        { tenantId: d10Tenant, name: 'Custom with both', confirmFreeTools: ['reminder_create', 'comment_add'] },
        { tenantId: d10Tenant, name: 'Owner', presetRole: 'super_admin' },
        { tenantId: d10Tenant, name: 'Admin', presetRole: 'admin' },
        { tenantId: d10Tenant, name: LEGACY_MCP_ROLE_NAME, isSystem: true, confirmFreeTools: ['update_order_status'] },
      ],
    });
  });

  afterAll(async () => { await deleteTenantRows([d10Tenant]); });

  it('is one data statement', () => {
    expect(d10).toHaveLength(1);
    expect(d10[0].startsWith('UPDATE')).toBe(true);
  });

  it('gives a non-admin role both keys once, keeps its other keys, and leaves Owner, Admin and Legacy alone', async () => {
    await runD10();
    await runD10();
    expect(await freeOfD10('Manager')).toEqual(['comment_add', 'reminder_create']);
    expect(await freeOfD10('Custom with one')).toEqual(['comment_add', 'reminder_create']);
    expect(await freeOfD10('Custom with both')).toEqual(['reminder_create', 'comment_add']);
    expect(await freeOfD10('Owner')).toEqual([]);
    expect(await freeOfD10('Admin')).toEqual([]);
    expect(await freeOfD10(LEGACY_MCP_ROLE_NAME)).toEqual(['update_order_status']);
  });
});
