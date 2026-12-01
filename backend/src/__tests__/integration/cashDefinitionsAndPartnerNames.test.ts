/**
 * Pre-launch B2: the Dashboard cash tile (partner balances) and the Finance "Cash outstanding" tile (unpaid delivered
 * orders) are two definitions and each label says so; a deactivated partner that still holds cash keeps its name ("Partner #4" was shown for it).
 */
import { describe, it, expect, beforeAll, afterAll, jest } from '@jest/globals';
import request from 'supertest';
import '../mocks/logger.mock';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { runInTenant } from '../../utils/tenantContext';
import { seedTenantDefaults } from '../../services/tenantDefaultsService';
import agingService from '../../services/agingService';
import * as cash from '../../services/kpi/cash';
import { createTenant, deleteTenantRows, mkUser } from './helpers/twoTenants';
import { bearer } from './helpers/superAdminToken';
import { mkPartner } from './helpers/settlementFixtures';

jest.setTimeout(120_000);

const SUFFIX = Date.now();
const DAY = 24 * 60 * 60 * 1000;
let tenantId: string;
let owner: { id: number; token: string };
let customerId: number;

const delivered = async (agentId: number, cod: number, fee = 0) => {
  const at = new Date(Date.now() - 2 * DAY);
  const order = await prismaBase.order.create({
    data: { customerId, status: 'delivered', subtotal: cod, totalAmount: cod, codAmount: cod, deliveryAgentId: agentId, deliveryDate: at, deliveryFee: fee, tenantId } as any,
  });
  await prismaBase.agentCollection.create({ data: { tenantId, orderId: order.id, agentId, amount: cod - fee, status: 'draft', allocatedAmount: 0, collectionDate: at } });
};
const setBalance = (agentId: number, currentBalance: number) =>
  prismaBase.agentBalance.upsert({
    where: { agentId }, update: { currentBalance },
    create: { tenantId, agentId, currentBalance, totalCollected: currentBalance, totalDeposited: 0 },
  });

let active: number;
let inactive: number;

beforeAll(async () => {
  tenantId = (await createTenant('Cash agree')).id;
  await seedTenantDefaults(tenantId);
  owner = await mkUser(tenantId, 'owner', 'super_admin');
  customerId = (await prismaBase.customer.create({
    data: { firstName: 'Ama', lastName: 'Mensah', phoneNumber: `+2332${String(SUFFIX).slice(-8)}`, address: '3 Test Rd', state: 'Greater Accra', area: 'Accra', tenantId },
  })).id;
  active = (await mkPartner(tenantId, 'agreeA', { daysToPay: 30 })).id;
  inactive = (await mkPartner(tenantId, 'agreeB', { daysToPay: 30 })).id;
  // Open collections: 1,000 + 400 net of fees. The ledger balances say something else (as on staging: 2,850 against 2,400).
  await delivered(active, 1000);
  await delivered(inactive, 450, 50);
  await setBalance(active, 1700);
  await setBalance(inactive, 1150);
  await prismaBase.user.update({ where: { id: inactive }, data: { isActive: false } });
}, 60_000);

afterAll(async () => {
  await deleteTenantRows([tenantId]);
  await prismaBase.$disconnect();
});

describe('cash still with partners: two definitions, each one labelled', () => {
  it('Dashboard adds up the partner balances above zero; Finance counts unpaid delivered orders net of fees', async () => {
    const kpi = await cash.cashHeldByPartners(tenantId);
    expect(kpi.value).toBe('2850.00');
    expect(kpi.detail?.partners).toBe(2);
    const report = await runInTenant(tenantId, () => agingService.getAgingReport());
    expect(report.summary.totalOutstandingAmount).toBe('1400.00');
    const card = (await request(app).get('/api/financial/unpaid-by-age').set(bearer(owner.token))).body;
    expect(Number(card.total.amount)).toBe(1400);
  });

  it('the two tiles say what they count, and point at each other', async () => {
    const overview = (await request(app).get('/api/financial/overview').set(bearer(owner.token))).body;
    const tile = (overview.tiles ?? []).find((t: any) => t.key === 'cashOutstanding');
    expect(tile.tooltip).toContain('order by order');
    expect(tile.tooltip).toContain('running balance');
  });
});

describe('partner names in the aging report', () => {
  it('a deactivated partner that still holds cash keeps its name, not "Partner #id"', async () => {
    const report = (await request(app).get('/api/financial/agent-aging').set(bearer(owner.token))).body;
    const row = report.partners.find((p: any) => p.agentId === inactive);
    expect(row).toBeDefined();
    expect(row.name).toBe('agreeB T');
    expect(row.name).not.toMatch(/^Partner #/);
  });
});
