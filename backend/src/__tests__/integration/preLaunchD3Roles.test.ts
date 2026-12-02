/**
 * Pre-launch D3, item 5: a person made outside the app holds no role until the startup fill runs. After it, the role cards, the
 * people table and the staff list read the person as the holder of their base role. Item 3: the people table carries the display name.
 */
import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { runInTenant } from '../../utils/tenantContext';
import { assignUsersToPositionRoles } from '../../services/systemRoleService';
import { bearer, superAdminToken } from './helpers/superAdminToken';
import { createTwoTenants, TwoTenants } from './helpers/twoTenants';

jest.setTimeout(90_000);

let pair: TwoTenants;
let owner: string;

beforeAll(async () => {
  pair = await createTwoTenants('d3roles');
  owner = await superAdminToken(pair.a.id, pair.a.slug);
}, 90_000);

afterAll(async () => {
  await pair.cleanup();
  await prismaBase.$disconnect();
});

describe('role holders after the startup fill', () => {
  it('the call rep has no role before, and holds Call rep after, on the cards and in the people table', async () => {
    const repId = pair.a.users.salesRep.id;
    await prismaBase.user.update({ where: { id: repId }, data: { displayName: 'Rep Display' } });
    await prismaBase.roleAssignment.deleteMany({ where: { holderId: repId } });
    const before = await request(app).get('/api/staff').set(bearer(owner));
    expect(before.body.staff.find((s: any) => s.id === repId).positions).toEqual([]);

    await runInTenant(pair.a.id, () => assignUsersToPositionRoles(pair.a.id));

    const after = await request(app).get('/api/staff').set(bearer(owner));
    const row = after.body.staff.find((s: any) => s.id === repId);
    expect(row.positions.map((p: any) => p.name)).toEqual(['Call rep']);
    expect(row.displayName).toBe('Rep Display');
    const cards = await request(app).get('/api/roles/overview').set(bearer(owner));
    const callRep = cards.body.roles.find((r: any) => r.name === 'Call rep');
    expect(callRep.holders.map((h: any) => h.userId ?? h.id ?? h.holder?.id)).toContain(repId);
  });

  it('the Owner role shows every tool on, even when its saved grid lacks one', async () => {
    const ownerRole = await prismaBase.role.findFirstOrThrow({ where: { tenantId: pair.a.id, presetRole: 'super_admin' } });
    await prismaBase.role.update({ where: { id: ownerRole.id }, data: { permissions: { orders: ['view'] } } });
    const res = await request(app).get(`/api/roles/${ownerRole.id}`).set(bearer(owner));
    expect(res.status).toBe(200);
    const role = res.body.role ?? res.body;
    expect(role.toolCount).toBe(role.toolTotal);
    expect(role.tools).toContain('update_order_status');
  });
});
