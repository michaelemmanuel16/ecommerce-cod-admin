import { describe, it, expect } from 'vitest';
import type { BillingPlan, Subscription } from '../../services/billing.service';
import { limitNotice, trialNotice } from '../../utils/planNotice';

const plan = (name: string, displayName: string, maxOrders: number | null, priceNGN: number | null): BillingPlan => ({
  id: name, name, displayName, maxOrders, maxUsers: null, priceGHS: 0, priceNGN, paystackPlanCode: priceNGN ? `PLN_${name}` : null, features: {}, isActive: true,
});
const PLANS = [plan('starter', 'Starter', 1500, 15000), plan('growth', 'Growth', 5000, 30000), plan('scale', 'Scale', 20000, 65000), plan('enterprise', 'Enterprise', null, null)];
const sub = (over: Partial<Subscription>): Subscription => ({
  plan: PLANS[0], subscriptionStatus: 'active', trialEndsAt: null, subscriptionCode: null, renewsAt: null, paymentFailedAt: null, cardLast4: null,
  freeAccessExpiresAt: null, nextChargeAmount: null, billingEnabled: true, usage: { ordersThisMonth: 0, maxOrders: 1500 }, ...over,
});
const used = (index: number, orders: number) => sub({ plan: PLANS[index], usage: { ordersThisMonth: orders, maxOrders: PLANS[index].maxOrders } });

describe('limitNotice', () => {
  it.each([[1199, undefined], [1200, 'near'], [1499, 'near'], [1500, 'reached'], [1501, 'reached']])('Starter with %i orders: %s', (orders, stage) => {
    expect(limitNotice(used(0, orders), PLANS)?.stage).toBe(stage);
  });

  it.each([
    [0, 'Orders still come in. Extra orders cost ₦15,000 for each 1,000. Growth costs ₦30,000 a month for 5,000 orders.'],
    [1, 'Orders still come in. Extra orders cost ₦12,000 for each 1,000. Scale costs ₦65,000 a month for 20,000 orders.'],
    [2, 'Orders still come in. Extra orders cost ₦8,000 for each 1,000. Enterprise has unlimited orders. Contact sales for the price.'],
  ])('plan %i at its limit names its own extra price and the next plan', (index, text) => {
    expect(limitNotice(used(index, PLANS[index].maxOrders!), PLANS)?.text).toBe(text);
  });

  it('no plan and a plan with no limit never have a notice', () => {
    expect(limitNotice(sub({ plan: null, usage: { ordersThisMonth: 99999, maxOrders: null } }), PLANS)).toBeNull();
    expect(limitNotice(used(3, 99999), PLANS)).toBeNull();
  });
});

describe('trialNotice', () => {
  const start = new Date('2026-12-01T09:00:00Z');
  const at = (days: number) => new Date(start.getTime() + days * 24 * 60 * 60 * 1000);
  const trial = sub({ subscriptionStatus: 'trialing', trialEndsAt: at(7).toISOString() });

  it.each([[0, 'running'], [4.99, 'running'], [5, 'ending'], [6.99, 'ending'], [7, 'ended'], [30, 'ended']])('%d days after signup: %s', (days, stage) => {
    expect(trialNotice(trial, PLANS, at(days))?.stage).toBe(stage);
  });

  it('does not ask for payment while no plan can be bought', () => {
    const closed = PLANS.map((p) => ({ ...p, paystackPlanCode: null }));
    expect(trialNotice(trial, closed, at(5))?.text).toBe('You can subscribe soon.');
    expect(trialNotice(trial, closed, at(7))?.text).not.toMatch(/Pick a plan/);
  });

  it('a paid or free store has no trial notice, also with an old end date', () => {
    expect(trialNotice(sub({ trialEndsAt: at(7).toISOString() }), PLANS, at(8))).toBeNull();
  });
});
