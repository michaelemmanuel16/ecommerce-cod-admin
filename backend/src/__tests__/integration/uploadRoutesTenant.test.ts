/**
 * Every multer route with a file of real size: it arrives in several parts, and the parser then finishes
 * outside the request's tenant context. Storage (R2) is mocked.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { seedTenantDefaults } from '../../services/tenantDefaultsService';
import { createTenant, deleteTenantRows, mkUser } from './helpers/twoTenants';
import { bearer } from './helpers/superAdminToken';

// Plain functions, not jest.fn: resetMocks would wipe a jest.fn implementation.
jest.mock('../../config/r2', () => ({
  ...(jest.requireActual('../../config/r2') as object),
  isR2Configured: () => true,
  uploadToR2: async (_buffer: Buffer, key: string) => `https://img.test/${key}`,
}));
jest.mock('../../middleware/bulkRateLimiter', () => {
  const pass = (_req: unknown, _res: unknown, next: () => void) => next();
  return { bulkImportRateLimiter: pass, bulkOrderRateLimiter: pass };
});

jest.setTimeout(120_000);

const SUFFIX = Date.now();
let tenantId: string;
let owner: { id: number; token: string };

const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(600 * 1024)]);

// 10 rows; an extra column, which the importer ignores, brings the file to about 600 KB
const csv = Buffer.from([
  'customer_name,phone,address,region,product,quantity,price,status,filler',
  ...Array.from({ length: 10 }, (_, i) =>
    `Buyer ${i},024${String(SUFFIX).slice(-6)}${i},${i} Import Road,Ashanti,Copybook Set,1,50,pending_confirmation,${'x'.repeat(60 * 1024)}`),
].join('\n') + '\n');

const post = (url: string) => request(app).post(url).set(bearer(owner.token));

beforeAll(async () => {
  tenantId = (await createTenant('Upload Routes')).id;
  await seedTenantDefaults(tenantId);
  await prismaBase.product.create({ data: { sku: `UPL-${SUFFIX}`, name: 'Copybook Set', category: 'x', price: 50, stockQuantity: 500, tenantId } });
  owner = await mkUser(tenantId, 'upl-owner', 'super_admin');
}, 60_000);

afterAll(async () => {
  await deleteTenantRows([tenantId]);
  await prismaBase.$disconnect();
});

describe('uploads of real size', () => {
  it('POST /api/upload', async () => {
    const res = await post('/api/upload').attach('image', png, { filename: 'a.png', contentType: 'image/png' });
    expect({ status: res.status, body: res.body }).toMatchObject({ status: 200 });
  });

  it('POST /api/orders/upload/validate', async () => {
    const res = await post('/api/orders/upload/validate').attach('file', csv, 'orders.csv');
    expect({ status: res.status, body: res.body }).toMatchObject({ status: 200, body: { total: 10, ready: 10 } });
  });

  it('POST /api/orders/upload', async () => {
    const res = await post('/api/orders/upload').attach('file', csv, 'orders.csv');
    expect({ status: res.status, body: res.body }).toMatchObject({ status: 200, body: { results: { success: 10 } } });
  });

  it('POST /api/users/me/photo', async () => {
    const res = await post('/api/users/me/photo').attach('photo', png, { filename: 'me.png', contentType: 'image/png' });
    expect({ status: res.status, body: res.body }).toMatchObject({ status: 200 });
  });
});
