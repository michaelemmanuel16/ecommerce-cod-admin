import type { BillingPlan, Subscription } from '../services/billing.service';
import { EXTRA_ORDERS_BLOCK, extraOrdersPrice } from '../config/plans';
import { formatCurrency, formatDate, formatNumber } from './format';

/**
 * The words and rules of the trial and order-limit messages. The app banner and the Billing tab both read them here,
 * so the two always say the same. A notice never blocks anything: an order is never refused for a plan or a trial.
 */

/** The warning shows from this share of the plan's order limit. */
const NEAR_LIMIT_PERCENT = 80;
/** The reminder shows this long before the trial ends: day 5 of the 7. */
const REMIND_BEFORE_END_MS = 2 * 24 * 60 * 60 * 1000;

export interface TrialNotice {
  /** `running` is before day 5: the Billing tab shows it, the banner does not. */
  stage: 'running' | 'ending' | 'ended';
  title: string;
  text: string;
}

export interface LimitNotice {
  stage: 'near' | 'reached';
  title: string;
  text: string;
}

/** True when at least one plan can be bought in the app now. */
export const canSubscribe = (sub: Subscription | null, plans: BillingPlan[]): boolean =>
  sub?.billingEnabled !== false && plans.some((p) => p.paystackPlanCode);

/** Null: not on a trial. A trial that ended keeps the status `trialing` until the first payment. */
export function trialNotice(sub: Subscription | null, plans: BillingPlan[], now: Date = new Date()): TrialNotice | null {
  if (sub?.subscriptionStatus !== 'trialing' || !sub.trialEndsAt) return null;
  const left = new Date(sub.trialEndsAt).getTime() - now.getTime();
  const date = formatDate(sub.trialEndsAt);
  const open = canSubscribe(sub, plans);
  if (left <= 0) {
    return {
      stage: 'ended',
      title: `Your free trial ended on ${date}.`,
      text: `Your orders still come in and nothing is blocked. ${open ? 'Pick a plan and pay to continue.' : 'You can subscribe soon.'}`,
    };
  }
  if (left <= REMIND_BEFORE_END_MS) {
    return { stage: 'ending', title: `Your free trial ends on ${date}.`, text: open ? 'Pick a plan and pay to continue.' : 'You can subscribe soon.' };
  }
  return { stage: 'running', title: `Your free trial runs until ${date}.`, text: 'You have full access and no card is needed.' };
}

/** What the next plan up costs, in one sentence. Empty when there is none. `plans` come in price order, Enterprise last. */
function nextPlanText(plan: BillingPlan, plans: BillingPlan[]): string {
  const at = plans.findIndex((p) => p.name === plan.name);
  const next = at === -1 ? undefined : plans[at + 1];
  if (!next) return '';
  const orders = next.maxOrders ? `${formatNumber(next.maxOrders)} orders` : 'unlimited orders';
  return next.priceNGN == null
    ? ` ${next.displayName} has ${orders}. Contact sales for the price.`
    : ` ${next.displayName} costs ${formatCurrency(Number(next.priceNGN), 'NGN')} a month for ${orders}.`;
}

/** Null: under the warning share, or no limit (no plan, Free, Enterprise). */
export function limitNotice(sub: Subscription | null, plans: BillingPlan[]): LimitNotice | null {
  const max = sub?.usage?.maxOrders;
  if (!sub?.plan || !max) return null;
  const used = sub.usage.ordersThisMonth;
  if (used * 100 < max * NEAR_LIMIT_PERCENT) return null;
  const title = `You have ${formatNumber(used)} orders this month. Your plan includes ${formatNumber(max)}.`;
  if (used < max) return { stage: 'near', title, text: 'Orders still come in after the limit.' };
  const extra = extraOrdersPrice(sub.plan.name);
  const extraText = extra === null ? '' : ` Extra orders cost ${formatCurrency(extra, 'NGN')} for each ${formatNumber(EXTRA_ORDERS_BLOCK)}.`;
  return { stage: 'reached', title, text: `Orders still come in.${extraText}${nextPlanText(sub.plan, plans)}` };
}
