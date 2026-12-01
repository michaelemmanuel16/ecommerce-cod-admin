/**
 * Pre-launch C1: the "Edit person" dialog of the partner drawer. Every field it sends is read back by the drawer's API
 * (GET /api/delivery-partners/:id): name, email, phone through the user route; base town, vehicle type and vehicle ID
 * through the partner route. A base town set in the dialog is the one the Fees tab shows (same profile field).
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';
import { createTenant, mkUser, deleteTenantRows } from './helpers/twoTenants';
import { bearer } from './helpers/superAdminToken';

jest.setTimeout(120_000);

let tenantId: string;
let admin: { id: number; token: string };
let agent: { id: number; token: string };

describe('partner edit read-back', () => {
  beforeAll(async () => {
    tenantId = (await createTenant('Partner edit')).id;
    admin = await mkUser(tenantId, 'peadmin', 'admin');
    agent = await mkUser(tenantId, 'peagent', 'delivery_agent');
  });

  afterAll(async () => {
    await deleteTenantRows([tenantId]);
  });

  it('name, email, phone, base town, vehicle type, vehicle ID and active all read back', async () => {
    const u = await request(app).put(`/api/users/${agent.id}`).set(bearer(admin.token))
      .send({ firstName: 'Kojo', lastName: 'Boateng', email: `kojo-${Date.now()}@codadmin.test`, phoneNumber: '0244111222', isActive: true });
    expect(u.status).toBe(200);
    const p = await request(app).patch(`/api/delivery-partners/${agent.id}`).set(bearer(admin.token))
      .send({ baseTown: 'Greater Accra', vehicleType: 'Car', vehicleId: 'GR-1234' });
    expect(p.status).toBe(200);

    const got = await request(app).get(`/api/delivery-partners/${agent.id}`).set(bearer(admin.token));
    expect(got.status).toBe(200);
    expect(got.body.partner).toMatchObject({
      firstName: 'Kojo', lastName: 'Boateng', phoneNumber: '0244111222', isActive: true,
      vehicleType: 'Car', vehicleId: 'GR-1234', profile: { baseTown: 'Greater Accra' },
    });
    expect(got.body.partner.email).toContain('kojo-');
  });

  it('the vehicle ID and base town can be cleared; a later user save does not wipe them', async () => {
    await request(app).patch(`/api/delivery-partners/${agent.id}`).set(bearer(admin.token)).send({ baseTown: 'Kumasi', vehicleId: 'KS-9' });
    // The dialog's user save carries no vehicle or town fields
    const u = await request(app).put(`/api/users/${agent.id}`).set(bearer(admin.token)).send({ firstName: 'Kojo', isActive: true });
    expect(u.status).toBe(200);
    let got = await request(app).get(`/api/delivery-partners/${agent.id}`).set(bearer(admin.token));
    expect(got.body.partner).toMatchObject({ vehicleId: 'KS-9', profile: { baseTown: 'Kumasi' } });

    await request(app).patch(`/api/delivery-partners/${agent.id}`).set(bearer(admin.token)).send({ baseTown: null, vehicleId: null });
    got = await request(app).get(`/api/delivery-partners/${agent.id}`).set(bearer(admin.token));
    expect(got.body.partner.vehicleId).toBeNull();
    expect(got.body.partner.profile.baseTown).toBeNull();
  });
});
