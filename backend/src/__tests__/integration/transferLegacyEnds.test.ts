/**
 * Pre-launch C1: an old allocation row (agent set, no location) shows the agent as To and the store as From
 * in the transfer history, instead of two dashes. A row with locations keeps its location names.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { createTenant, mkUser, deleteTenantRows } from './helpers/twoTenants';
import { bearer } from './helpers/superAdminToken';

jest.setTimeout(120_000);

let tenantId: string;
let admin: { id: number; token: string };
let agent: { id: number; token: string };
let productId: number;

describe('transfer history ends of old rows', () => {
  beforeAll(async () => {
    tenantId = (await createTenant('Legacy ends')).id;
    admin = await mkUser(tenantId, 'legacyadmin', 'admin');
    agent = await mkUser(tenantId, 'legacyagent', 'delivery_agent', { firstName: 'Ama', lastName: 'Mensah' });
    productId = (await prismaBase.product.create({ data: { sku: `LE-${Date.now()}`, name: 'Legacy copybook', category: 'x', price: 5, stockQuantity: 0, tenantId } })).id;
    await prismaBase.inventoryTransfer.create({ data: { tenantId, transferType: 'allocation', productId, quantity: 7, toAgentId: agent.id, createdById: admin.id, status: 'received' } });
  });

  afterAll(async () => {
    await deleteTenantRows([tenantId]);
  });

  it('names the agent as To and the store as From', async () => {
    const res = await request(app).get('/api/inventory/transfers?type=allocation').set(bearer(admin.token));
    expect(res.status).toBe(200);
    const row = res.body.transfers.find((t: any) => t.quantity === 7);
    expect(row.fromLocation).toBeNull();
    expect(row.fromName).toBe('Store stock');
    expect(row.toName).toBe('Ama Mensah');
  });

  it('the CSV export names the same ends, with no blank cell', async () => {
    const res = await request(app).get('/api/inventory/transfers/export.csv?type=allocation').set(bearer(admin.token));
    expect(res.status).toBe(200);
    const line = res.text.split('\r\n').find((l: string) => l.includes('Legacy copybook'));
    expect(line).toContain('"Allocation","Store stock","Ama Mensah"');
  });

  it('a finished order fulfilment reads "Sent out" in the CSV, like the table, and a plain receipt reads "Received"', async () => {
    await prismaBase.inventoryTransfer.create({ data: { tenantId, transferType: 'order_fulfillment', productId, quantity: 3, createdById: admin.id, status: 'received', receivedQuantity: 3 } });
    const res = await request(app).get('/api/inventory/transfers/export.csv').set(bearer(admin.token));
    const lines = res.text.split('\r\n').filter((l: string) => l.includes('Legacy copybook'));
    expect(lines.find((l: string) => l.includes('"Order fulfillment"'))).toContain('"Sent out"');
    expect(lines.find((l: string) => l.includes('"Allocation"'))).toContain('"Received"');
  });
});
