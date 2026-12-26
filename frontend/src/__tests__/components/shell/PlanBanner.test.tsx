import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { PlanBanner } from '../../../components/shell/PlanBanner';

const getSubscription = vi.fn();
const startSubscription = vi.fn();
const getPlans = vi.fn();
vi.mock('../../../services/billing.service', () => ({
  billingService: {
    getSubscription: (...a: unknown[]) => getSubscription(...a),
    startSubscription: (...a: unknown[]) => startSubscription(...a),
    getPlans: (...a: unknown[]) => getPlans(...a),
  },
}));

const sub = (over: Record<string, unknown>) => ({
  plan: { name: 'growth', displayName: 'Growth' },
  subscriptionStatus: 'pending',
  billingEnabled: true,
  ...over,
});

const renderBanner = (at = '/') => render(<MemoryRouter initialEntries={[at]}><PlanBanner /></MemoryRouter>);

describe('Plan banner (F-108)', () => {
  beforeEach(() => vi.clearAllMocks());

  it('pending: asks to finish payment and sends the plan to Paystack', async () => {
    getSubscription.mockResolvedValue(sub({}));
    startSubscription.mockRejectedValue(new Error('down'));
    renderBanner();
    expect(await screen.findByText(/Complete payment to activate Growth/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: 'Resume payment' }));
    expect(startSubscription).toHaveBeenCalledWith('growth');
    // the failed start puts the button back
    await waitFor(() => expect(screen.getByRole('button', { name: 'Resume payment' })).toBeEnabled());
  });

  it('past due: links to billing and has no payment button', async () => {
    getSubscription.mockResolvedValue(sub({ subscriptionStatus: 'past_due' }));
    renderBanner();
    expect(await screen.findByText(/last payment did not go through/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open billing' })).toHaveAttribute('href', '/settings?tab=billing');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('pending with billing off: links to billing instead of Paystack', async () => {
    getSubscription.mockResolvedValue(sub({ billingEnabled: false }));
    renderBanner();
    expect(await screen.findByRole('link', { name: 'Open billing' })).toBeInTheDocument();
  });

  it('active plan or a failed request shows nothing', async () => {
    getSubscription.mockResolvedValueOnce(sub({ subscriptionStatus: 'active' }));
    const first = renderBanner();
    await waitFor(() => expect(getSubscription).toHaveBeenCalledTimes(1));
    expect(first.container).toBeEmptyDOMElement();
    first.unmount();
    getSubscription.mockRejectedValueOnce(new Error('offline'));
    const second = renderBanner();
    await waitFor(() => expect(getSubscription).toHaveBeenCalledTimes(2));
    expect(second.container).toBeEmptyDOMElement();
  });
});

const DAY = 24 * 60 * 60 * 1000;
const PLANS = [
  { name: 'starter', displayName: 'Starter', priceNGN: '15000', maxOrders: 1500, paystackPlanCode: 'PLN_s' },
  { name: 'growth', displayName: 'Growth', priceNGN: '30000', maxOrders: 5000, paystackPlanCode: 'PLN_g' },
];
/** A Starter seller on a trial, `daysAgo` days after signup, with `orders` this month. */
const trial = (daysAgo: number, orders = 0) => sub({
  plan: PLANS[0], subscriptionStatus: 'trialing', trialEndsAt: new Date(Date.now() + (7 - daysAgo) * DAY).toISOString(),
  usage: { ordersThisMonth: orders, maxOrders: 1500 },
});

describe('Trial and order-limit banners', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    getPlans.mockResolvedValue(PLANS);
  });

  it('before day 5 a trial shows nothing', async () => {
    getSubscription.mockResolvedValue(trial(1));
    const { container } = renderBanner();
    await waitFor(() => expect(getPlans).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
  });

  it('day 5 gives the end date and a link to Billing', async () => {
    getSubscription.mockResolvedValue(trial(5));
    renderBanner();
    expect(await screen.findByText(/Your free trial ends on/)).toBeInTheDocument();
    expect(screen.getByText(/Pick a plan and pay to continue/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open billing' })).toHaveAttribute('href', '/settings?tab=billing');
  });

  it('day 7 says the trial ended and that orders still come in', async () => {
    getSubscription.mockResolvedValue(trial(7));
    renderBanner();
    expect(await screen.findByText(/Your free trial ended on/)).toBeInTheDocument();
    expect(screen.getByText(/Your orders still come in/)).toBeInTheDocument();
  });

  it('at the limit shows both prices; on the Billing tab the tab says it, not the banner', async () => {
    getSubscription.mockResolvedValue(trial(1, 1500));
    const first = renderBanner();
    expect(await screen.findByText(/Extra orders cost ₦15,000 for each 1,000\. Growth costs ₦30,000 a month for 5,000 orders\./)).toBeInTheDocument();
    first.unmount();
    getPlans.mockClear();
    const second = renderBanner('/settings?tab=billing');
    await waitFor(() => expect(getPlans).toHaveBeenCalled());
    expect(second.container).toBeEmptyDOMElement();
  });

  it('a store with no plan shows nothing, however many orders it has', async () => {
    getSubscription.mockResolvedValue(sub({ plan: null, subscriptionStatus: 'active', usage: { ordersThisMonth: 90000, maxOrders: null } }));
    const { container } = renderBanner();
    await waitFor(() => expect(getSubscription).toHaveBeenCalled());
    expect(container).toBeEmptyDOMElement();
    expect(getPlans).not.toHaveBeenCalled();
  });

  it('an app that stays open picks up a new count without a reload', async () => {
    vi.useFakeTimers();
    try {
      getSubscription.mockResolvedValueOnce(trial(1, 1199)).mockResolvedValue(trial(1, 1200));
      renderBanner();
      await act(() => vi.advanceTimersByTimeAsync(1000));
      expect(screen.queryByText(/You have/)).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(5 * 60 * 1000));
      expect(screen.getByText('You have 1,200 orders this month. Your plan includes 1,500.')).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });
});
