/**
 * M12-T15 follow-up: the default Manager can open the Staff page (read only). Covers: GET /api/staff and GET /api/roles/overview are 200
 * for a Manager holder, a staff write and a role edit are 403; the data step adds users:view only to a seeded Manager role that still has
 * the old default grid (a role the owner edited is not touched), and a second run changes nothing.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { clearAuthCache, disconnectPrisma } from '../../mcp/auth';
import { bearer } from './helpers/superAdminToken';
import { createTenant, createTwoTenants, deleteTenantRows, mkUser, TwoTenants } from './helpers/twoTenants';
import { migrationStatements } from './helpers/migrationSql';
import { defaultRolePermissions } from '../../config/defaultRolePermissions';

jest.setTimeout(120_000);

const NAME = '20261130100000_m12_manager_users_view';
const statements = migrationStatements(NAME);
const run = async () => { for (const sql of statements) await prismaBase.$executeRawUnsafe(sql); };

let pair: TwoTenants;
let manager: { id: number; token: string };
const extraTenants: string[] = [];

describe('the default Manager reads the Staff page', () => {
  beforeAll(async () => {
    pair = await createTwoTenants('mgrstaff');
    manager = await mkUser(pair.a.id, 'mgr', 'manager');
    const role = await prismaBase.role.findFirstOrThrow({ where: { tenantId: pair.a.id, name: 'Manager' } });
    await prismaBase.roleAssignment.create({ data: { tenantId: pair.a.id, roleId: role.id, holderId: manager.id, fromDate: new Date() } });
  }, 120_000);

  afterAll(async () => {
    clearAuthCache();
    await pair.cleanup();
    await deleteTenantRows(extraTenants);
    await disconnectPrisma();
    await prismaBase.$disconnect();
  });

  it('the default grid gives the Manager users:view and nothing else on users', () => {
    expect(defaultRolePermissions().manager.users).toEqual(['view']);
  });

  it('GET /api/staff and GET /api/roles/overview are 200', async () => {
    expect((await request(app).get('/api/staff').set(bearer(manager.token))).status).toBe(200);
    expect((await request(app).get('/api/roles/overview').set(bearer(manager.token))).status).toBe(200);
  });

  it('staff and role writes are still 403', async () => {
    const t = bearer(manager.token);
    const other = pair.a.users.salesRep.id;
    expect((await request(app).post('/api/staff/invite').set(t).send({ email: 'x@codadmin.test', firstName: 'X', lastName: 'Y', roleId: 1 })).status).toBe(403);
    expect((await request(app).put(`/api/staff/${other}`).set(t).send({ firstName: 'Z' })).status).toBe(403);
    expect((await request(app).post(`/api/staff/${other}/deactivate`).set(t).send({})).status).toBe(403);
    expect((await request(app).delete(`/api/staff/${other}`).set(t)).status).toBe(403);
    const role = await prismaBase.role.findFirstOrThrow({ where: { tenantId: pair.a.id, name: 'Call rep' } });
    expect((await request(app).put(`/api/roles/${role.id}`).set(t).send({ name: 'Renamed' })).status).toBe(403);
    expect((await request(app).put(`/api/roles/${role.id}/permissions`).set(t).send({ permissions: { orders: ['view'] } })).status).toBe(403);
    expect((await request(app).post(`/api/roles/${role.id}/assign`).set(t).send({ holderId: other })).status).toBe(403);
  });
});

describe('the data step for a saved Manager role', () => {
  const oldDefault = () => ({ ...defaultRolePermissions().manager, users: [] as string[] });
  const mk = async (label: string, permissions: object, name = 'Manager') => {
    const t = (await createTenant(label)).id;
    extraTenants.push(t);
    await prismaBase.role.create({ data: { tenantId: t, name, presetRole: 'manager', permissions } });
    return t;
  };
  const usersOf = async (t: string, name = 'Manager') => ((await prismaBase.role.findFirstOrThrow({ where: { tenantId: t, name } })).permissions as any).users;

  it('adds view to an unedited Manager (a stored subset, any order), skips an edited one and a custom role, and a second run changes nothing', async () => {
    const plain = await mk('mgrold', oldDefault());
    const reordered = await mk('mgrord', { users: [], orders: ['assign', 'view', 'update', 'bulk_import'], analytics: ['view', 'export'] });
    const editedCell = await mk('mgredit', { ...oldDefault(), orders: ['view', 'update', 'bulk_import', 'assign', 'delete'] });
    const editedUsers = await mk('mgrusr', { ...oldDefault(), users: ['update'] });
    const custom = await mk('mgrcust', oldDefault(), 'Team lead');
    await run();
    expect(await usersOf(plain)).toEqual(['view']);
    expect(await usersOf(reordered)).toEqual(['view']);
    expect(await usersOf(editedCell)).toEqual([]);
    expect(await usersOf(editedUsers)).toEqual(['update']);
    expect(await usersOf(custom, 'Team lead')).toEqual([]);
    await run();
    expect(await usersOf(plain)).toEqual(['view']);
  });
});
