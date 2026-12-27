import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { BillingTab } from '../../pages/settings/BillingTab';
import type { BillingPlan, Subscription } from '../../services/billing.service';

const getPlans = vi.fn();
const getSubscription = vi.fn();
const startSubscription = vi.fn();
const cancelSubscription = vi.fn();
vi.mock('../../services/billing.service', () => ({
  billingService: {
    getPlans: (...a: unknown[]) => getPlans(...a),
    getSubscription: (...a: unknown[]) => getSubscription(...a),
    startSubscription: (...a: unknown[]) => startSubscription(...a),
    cancelSubscription: (...a: unknown[]) => cancelSubscription(...a),
  },
}));

const plan = (name: string, displayName: string, over: Partial<BillingPlan> = {}): BillingPlan => ({
  id: name, name, displayName, maxOrders: null, maxUsers: null, priceGHS: 0, priceNGN: null, paystackPlanCode: `PLN_${name}`, features: {}, isActive: true, ...over,
});
const PLANS = [
  plan('free', 'Free'),
  plan('starter', 'Starter', { maxOrders: 1500, maxUsers: 5, priceNGN: 15000 }),
  plan('growth', 'Growth', { maxOrders: 5000, maxUsers: 15, priceNGN: 30000 }),
  plan('scale', 'Scale', { maxOrders: 20000, priceNGN: 65000 }),
  plan('enterprise', 'Enterprise'),
];
const sub = (over: Partial<Subscription> = {}): Subscription => ({
  plan: PLANS[0], subscriptionStatus: 'active', trialEndsAt: null, subscriptionCode: null, renewsAt: null, paymentFailedAt: null, cardLast4: null,
  freeAccessExpiresAt: null, nextChargeAmount: null, billingEnabled: true, usage: { ordersThisMonth: 1445, maxOrders: null }, ...over,
});
const growth = (orders: number, over: Partial<Subscription> = {}) =>
  sub({ plan: PLANS[2], subscriptionCode: 'SUB_1', renewsAt: '2026-11-12T00:00:00.000Z', nextChargeAmount: 30000, cardLast4: '4081', usage: { ordersThisMonth: orders, maxOrders: 5000 }, ...over });

beforeEach(() => {
  [getPlans, getSubscription, startSubscription, cancelSubscription].forEach((m) => m.mockReset());
  getPlans.mockResolvedValue(PLANS);
  getSubscription.mockResolvedValue(sub());
});

describe('Billing & plans tab (M3-T65, F-1234)', () => {
  it('the Free plan shows as the current plan with no limit and no usage bar', async () => {
    render(<BillingTab />);
    expect(await screen.findByText('Free')).toBeInTheDocument();
    expect(screen.getByText('no limit on your plan')).toBeInTheDocument();
    // No literal "None" on the plan summary (QA-04)
    expect(screen.getByText('No limit')).toBeInTheDocument();
    expect(screen.getByText('Nothing due')).toBeInTheDocument();
    expect(screen.queryByText('None')).not.toBeInTheDocument();
    expect(screen.getByText('1,445')).toBeInTheDocument();
    expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    expect(screen.queryByText(/Orders still come in/)).not.toBeInTheDocument();
    // Free is not offered in the plan list
    expect(screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual(['Starter', 'Growth', 'Scale', 'Enterprise']);
  });

  it('lists the live plans with their prices and limits from the API', async () => {
    render(<BillingTab />);
    await screen.findByText('Growth');
    expect(screen.getByText('₦15,000')).toBeInTheDocument();
    expect(screen.getByText('₦30,000')).toBeInTheDocument();
    expect(screen.getByText('₦65,000')).toBeInTheDocument();
    expect(screen.getByText('5,000 orders a month')).toBeInTheDocument();
    expect(screen.getByText('15 staff')).toBeInTheDocument();
    expect(screen.getByText('20,000 orders a month')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Contact sales' })).toHaveAttribute('href', 'mailto:support@codadminpro.com');
    expect(screen.getByRole('button', { name: 'Subscribe to Growth' })).toBeInTheDocument();
  });

  it('shows the usage bar for a plan with a limit: 1,445 of 5,000 is 29 percent, no notice', async () => {
    getSubscription.mockResolvedValue(growth(1445));
    render(<BillingTab />);
    const bar = await screen.findByRole('progressbar');
    expect(bar).toHaveAttribute('aria-valuenow', '29');
    expect(screen.getByText('of 5,000')).toBeInTheDocument();
    expect(screen.queryByText(/Orders still come in/)).not.toBeInTheDocument();
    expect(screen.getByText(/Renews on/)).toHaveTextContent('card ending 4081');
  });

  it('warns from 80 percent, never earlier, and with no blocking text', async () => {
    getSubscription.mockResolvedValue(growth(3999)); // rounds to 80% on the bar, but is under it
    const under = render(<BillingTab />);
    await screen.findByRole('progressbar');
    expect(screen.queryByText(/Orders still come in/)).not.toBeInTheDocument();
    under.unmount();

    getSubscription.mockResolvedValue(growth(4000));
    const { container } = render(<BillingTab />);
    expect(await screen.findByText('You have 4,000 orders this month. Your plan includes 5,000.')).toBeInTheDocument();
    expect(container.textContent).not.toMatch(/Extra orders cost|over the limit|new orders wait|blocked/i);
    expect(screen.getByRole('button', { name: 'Switch to Scale' })).toBeEnabled();
  });

  it('at 100 percent shows the extra-order price beside the price of the next plan up', async () => {
    getSubscription.mockResolvedValue(growth(5000));
    render(<BillingTab />);
    expect(await screen.findByText(/Extra orders cost/)).toHaveTextContent(
      'Orders still come in. Extra orders cost ₦12,000 for each 1,000. Scale costs ₦65,000 a month for 20,000 orders.',
    );
  });

  it('cancel asks first, keeps access until the cycle end, then reloads the subscription', async () => {
    getSubscription.mockResolvedValue(growth(100));
    cancelSubscription.mockResolvedValue({ status: 'cancelled', accessUntil: '2026-11-12' });
    render(<BillingTab />);
    await userEvent.click(await screen.findByRole('button', { name: 'Cancel subscription' }));
    expect(screen.getByText(/You keep access until the end of your current billing cycle/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Keep plan' }));
    expect(cancelSubscription).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'Cancel subscription' }));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel subscription' }));
    await waitFor(() => expect(cancelSubscription).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(getSubscription).toHaveBeenCalledTimes(2));
  });

  it('a failed payment banner stays and offers to update the payment method', async () => {
    getSubscription.mockResolvedValue(growth(100, { subscriptionStatus: 'past_due', paymentFailedAt: '2026-10-20T00:00:00.000Z' }));
    render(<BillingTab />);
    expect(await screen.findByText(/Your last payment failed/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Update payment method' })).toBeInTheDocument();
  });

  it('a plan without a Paystack code, or billing not set up, has no subscribe button', async () => {
    getPlans.mockResolvedValue([PLANS[0], { ...PLANS[2], paystackPlanCode: null }, PLANS[3], PLANS[4]]);
    render(<BillingTab />);
    await screen.findByText('Growth');
    expect(screen.getByText('Billing is being set up')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Subscribe to Growth' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Subscribe to Scale' })).toBeInTheDocument();
  });

  it('a running trial shows its end date, full access and nothing due', async () => {
    getSubscription.mockResolvedValue(growth(10, { subscriptionStatus: 'trialing', subscriptionCode: null, trialEndsAt: '2099-01-02T12:00:00.000Z' }));
    const { container } = render(<BillingTab />);
    expect(await screen.findByText('Your free trial runs until Jan 02, 2099.')).toBeInTheDocument();
    expect(screen.getByText('Free trial')).toBeInTheDocument();
    expect(screen.getByText('Nothing due')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 4, name: /Growth/ })).toHaveTextContent(/^GrowthTrial plan$/);
    expect(screen.queryByText('Current plan')).not.toBeInTheDocument();
    expect(container.textContent).not.toMatch(/No free trial/);
  });

  it('a trial that ended says so, says nothing is blocked and still offers the plans', async () => {
    getSubscription.mockResolvedValue(growth(10, { subscriptionStatus: 'trialing', subscriptionCode: null, trialEndsAt: '2026-01-02T12:00:00.000Z' }));
    render(<BillingTab />);
    expect(await screen.findByText('Your free trial ended on Jan 02, 2026.')).toBeInTheDocument();
    expect(screen.getByText('Trial ended')).toBeInTheDocument();
    expect(screen.getByText(/nothing is blocked\. Pick a plan and pay to continue/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Subscribe to Growth' })).toBeEnabled();
  });

  it('a trial that ended does not ask to pick a plan while no plan can be bought', async () => {
    getSubscription.mockResolvedValue(growth(10, { subscriptionStatus: 'trialing', subscriptionCode: null, trialEndsAt: '2026-01-02T12:00:00.000Z' }));
    getPlans.mockResolvedValue(PLANS.map((p) => ({ ...p, paystackPlanCode: null })));
    render(<BillingTab />);
    expect(await screen.findByText(/You can subscribe soon/)).toBeInTheDocument();
    expect(screen.queryByText(/Pick a plan/)).not.toBeInTheDocument();
  });

  it('billing not enabled shows the set-up note and no subscribe buttons', async () => {
    getSubscription.mockResolvedValue(sub({ billingEnabled: false }));
    render(<BillingTab />);
    expect(await screen.findByText(/Billing is being set up\. Plans are shown for reference/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Subscribe to/ })).not.toBeInTheDocument();
  });
});
