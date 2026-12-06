/**
 * Pre-launch D6: an add-on with a discount. The public form response carries the discount fields, and an order with that
 * add-on is charged the stored (discounted) add-on price, whatever price the buyer's browser sends. Real DB.
 */
import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, jest } from '@jest/globals';
import '../mocks/logger.mock';
import '../mocks/socketInstance.mock';
import request from 'supertest';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { metaCapiService } from '../../services/metaCapiService';
import { clearCheckoutFormConfigCache } from '../../services/checkoutFormService';
import { createTwoTenants, TwoTenants } from './helpers/twoTenants';
import { stockUp } from './helpers/stock';

jest.setTimeout(120_000);

let pair: TwoTenants;
let slug: string;
let packageId: number;
let addons: { half: number; fixed: number; plain: number; sourced: number };
let sourceProductId: number;
let capiSpy: jest.SpiedFunction<typeof metaCapiService.fireCapiPurchaseEvent>;

// One IP per test: the public order route is rate-limited per IP.
const place = (body: Record<string, unknown>, ip = '10.61.0.1') =>
  request(app).post(`/api/public/forms/${slug}/orders`).set('X-Forwarded-For', ip)
    .send({ totalAmount: 1, selectedPackage: { id: packageId, name: 'One', price: 1, quantity: 1 }, ...body });
const buyer = () => ({
  name: 'Ama Mensah', phoneNumber: `+23324${String(Date.now()).slice(-7)}`, state: 'Greater Accra', town: 'Osu', landmark: 'Near the Total station',
});

beforeAll(async () => {
  pair = await createTwoTenants('d6');
  const p = await prismaBase.product.create({
    data: { name: 'D6 product', sku: `D6-${Date.now()}`, category: 'test', price: 10, stockQuantity: 10, tenantId: pair.a.id } as never,
  });
  await stockUp(pair.a.id, p.id, 10);
  const src = await prismaBase.product.create({
    data: { name: 'D6 source product', sku: `D6S-${Date.now()}`, category: 'test', price: 6, stockQuantity: 10, tenantId: pair.a.id } as never,
  });
  await stockUp(pair.a.id, src.id, 10);
  sourceProductId = src.id;
  slug = `d6-${pair.a.slug}`;
  const form = await prismaBase.checkoutForm.create({
    data: { currency: 'GHS', name: slug, slug, productId: p.id, fields: [], styling: {}, regions: { available: ['Greater Accra'] }, tenantId: pair.a.id } as never,
  });
  packageId = (await prismaBase.formPackage.create({ data: { formId: form.id, name: 'One', price: 10, quantity: 1 } })).id;
  const addon = (name: string, data: Record<string, unknown>) => prismaBase.formUpsell.create({ data: { formId: form.id, name, ...data } as never }).then((u) => u.id);
  addons = {
    half: await addon('Half off', { price: 10, originalPrice: 20, discountType: 'percentage', discountValue: 50 }),
    fixed: await addon('Five off', { price: 15, originalPrice: 20, discountType: 'fixed', discountValue: 5 }),
    plain: await addon('No discount', { price: 8 }),
    sourced: await addon('Sourced headline', { price: 6, productId: sourceProductId }),
  };
});

beforeEach(() => { capiSpy = jest.spyOn(metaCapiService, 'fireCapiPurchaseEvent').mockResolvedValue(undefined); });
afterEach(() => { capiSpy.mockRestore(); clearCheckoutFormConfigCache(); });
afterAll(async () => { await pair.cleanup(); await prismaBase.$disconnect(); });

describe('add-on discount', () => {
  it('the public form response carries the discount fields of each add-on', async () => {
    const res = await request(app).get(`/api/public/forms/${slug}`);
    expect(res.status).toBe(200);
    const by = (name: string) => res.body.form.upsells.find((u: any) => u.name === name);
    expect(Number(by('Half off').price)).toBe(10);
    expect(Number(by('Half off').originalPrice)).toBe(20);
    expect(by('Half off').discountType).toBe('percentage');
    expect(Number(by('Half off').discountValue)).toBe(50);
    expect(by('Five off').discountType).toBe('fixed');
    expect(Number(by('Five off').originalPrice)).toBe(20);
    expect(by('No discount').discountType).toBe('none');
    expect(by('No discount').originalPrice).toBeNull();
    expect(JSON.stringify(res.body)).not.toMatch(/stopAtZeroStock|"productId"/);
  });

  it('an order with a discounted add-on is charged the discounted price, not what the browser sends', async () => {
    const res = await place({ formData: buyer(), selectedUpsells: [{ id: addons.half, price: 20 }, { id: addons.fixed, price: 20 }], totalAmount: 50 });
    expect(res.status).toBe(201);
    const order = await prismaBase.order.findUniqueOrThrow({ where: { id: res.body.orderId } });
    expect(Number(order.totalAmount)).toBe(35); // 10 package + 10 + 15
  });

  it('each add-on order line records where its name comes from: the Source product or Manual entry', async () => {
    const res = await place({ formData: buyer(), selectedUpsells: [{ id: addons.sourced, price: 6 }, { id: addons.plain, price: 8 }], totalAmount: 24 }, '10.61.0.2');
    expect(res.status).toBe(201);
    const lines = await prismaBase.orderItem.findMany({ where: { orderId: res.body.orderId, itemType: 'upsell' } });
    // This route saves no upsellId on the line, so find each line by its Headline.
    const meta = (name: string) => lines.find((l) => (l.metadata as { upsellName?: unknown } | null)?.upsellName === name)?.metadata;
    expect(meta('Sourced headline')).toMatchObject({ upsellSource: 'product' });
    expect(meta('No discount')).toMatchObject({ upsellSource: 'manual' });
    expect(lines.find((l) => (l.metadata as { upsellName?: unknown }).upsellName === 'Sourced headline')?.productId).toBe(sourceProductId);
  });
});
