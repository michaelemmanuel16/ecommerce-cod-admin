/**
 * Pre-launch D3, item 1: one North Star. A save through POST /api/targets/north-star is what /api/targets/tree, /api/targets/drivers
 * and the owner dashboard ladder read back (one `Target` store, no second copy).
 */
import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { bearer, superAdminToken } from './helpers/superAdminToken';
import { createTwoTenants, TwoTenants } from './helpers/twoTenants';

jest.setTimeout(90_000);

let pair: TwoTenants;
let owner: string;
const year = new Date().getUTCFullYear();

beforeAll(async () => {
  pair = await createTwoTenants('d3northstar');
  owner = await superAdminToken(pair.a.id, pair.a.slug);
}, 90_000);

afterAll(async () => {
  await prismaBase.auditLog.deleteMany({ where: { tenantId: pair.a.id, resource: 'target' } });
  await prismaBase.target.deleteMany({ where: { tenantId: { in: [pair.a.id, pair.b.id] } } });
  await pair.cleanup();
  await prismaBase.$disconnect();
});

describe('North Star readback across endpoints', () => {
  it('before a save, the tree and the dashboard both say there is none', async () => {
    const tree = await request(app).get(`/api/targets/tree?year=${year}`).set(bearer(owner));
    expect(tree.body.northStar).toBeNull();
    const dash = await request(app).get('/api/dashboard/owner').set(bearer(owner));
    expect(dash.body.ladder.year.target).toBeNull();
  });

  it('a save is read back by the tree, the drivers and the dashboard ladder', async () => {
    const save = await request(app).post('/api/targets/north-star').set(bearer(owner))
      .send({ year, annual: 1_200_000, mode: 'even', plannedAov: 255 });
    expect(save.status).toBe(201);
    await request(app).put('/api/targets/drivers').set(bearer(owner)).send({ year, confirmationRate: 72, deliverySuccessRate: 61, netMargin: 33 }).expect(200);

    const tree = await request(app).get(`/api/targets/tree?year=${year}`).set(bearer(owner));
    expect(tree.body.northStar.value).toBe('1200000.00');
    expect(tree.body.quarters.map((q: any) => Number(q.value))).toEqual([300_000, 300_000, 300_000, 300_000]);

    const drivers = await request(app).get(`/api/targets/drivers?year=${year}`).set(bearer(owner));
    expect(drivers.body).toMatchObject({
      plannedAov: { value: '255.00', source: 'manual' }, confirmationRate: { value: 72 }, deliverySuccessRate: { value: 61 }, netMargin: { value: 33 },
    });

    const dash = await request(app).get('/api/dashboard/owner').set(bearer(owner));
    expect(dash.body.ladder.year.target).toBe('1200000.00');
  });
});
