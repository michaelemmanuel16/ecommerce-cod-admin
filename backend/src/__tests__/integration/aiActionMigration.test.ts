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
