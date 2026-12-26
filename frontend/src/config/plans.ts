/**
 * The approved plans (owner, 5 Dec 2026) for the public Pricing page and signup. Prices are in ₦ a month.
 * The same prices, order and staff limits are in the backend `plans` table (migration 20261226060000), which the
 * signed-in Billing tab reads. Change both together. The extra-order price is only here.
 */
export type PaidPlanName = 'starter' | 'growth' | 'scale';
export type PlanName = PaidPlanName | 'enterprise';

export const TRIAL_DAYS = 7;
/** Extra orders are sold in full blocks of this many. */
export const EXTRA_ORDERS_BLOCK = 1000;
export const SALES_EMAIL = 'support@codadminpro.com';

export interface PlanInfo {
  name: PlanName;
  displayName: string;
  /** Null: the price is agreed with sales. */
  priceNGN: number | null;
  /** Price in ₦ of one block of EXTRA_ORDERS_BLOCK orders over the monthly limit. Null: agreed with sales. */
  extraOrdersPriceNGN: number | null;
  bestFor: string;
  recommended?: boolean;
}

export const PLANS: PlanInfo[] = [
  { name: 'starter', displayName: 'Starter', priceNGN: 15000, extraOrdersPriceNGN: 15000, bestFor: 'A new store with a small team' },
  { name: 'growth', displayName: 'Growth', priceNGN: 30000, extraOrdersPriceNGN: 12000, bestFor: 'A store that runs ads every day', recommended: true },
  { name: 'scale', displayName: 'Scale', priceNGN: 65000, extraOrdersPriceNGN: 8000, bestFor: 'A large team or two businesses' },
  { name: 'enterprise', displayName: 'Enterprise', priceNGN: null, extraOrdersPriceNGN: null, bestFor: 'Custom limits and support' },
];

/** Keep in step with SELF_SERVE_PLAN_NAMES in backend/src/config/billing.ts. The plan a new seller can start a trial on, from the ?plan= value; undefined for Enterprise or an unknown name. */
export const selfServePlan = (name: string | null | undefined): PlanInfo | undefined =>
  PLANS.find((p) => p.priceNGN !== null && p.name === name?.toLowerCase());

/** The extra-order price of a plan; null for Enterprise or an unknown name. */
export const extraOrdersPrice = (name: string): number | null => PLANS.find((p) => p.name === name)?.extraOrdersPriceNGN ?? null;

/** One value per plan, in the order of PLANS. true = included, false = not included. */
type Cells = [string | boolean, string | boolean, string | boolean, string | boolean];
export interface PlanRow {
  label: string;
  soon?: boolean;
  cells: Cells;
}

const ALL: Cells = [true, true, true, true];
const FROM_GROWTH: Cells = [false, true, true, true];
const FROM_SCALE: Cells = [false, false, true, true];

export const LIMIT_ROWS: PlanRow[] = [
  { label: 'Orders a month', cells: ['1,500', '5,000', '20,000', 'Unlimited'] },
  { label: 'Extra 1,000 orders', cells: PLANS.map((p) => (p.extraOrdersPriceNGN === null ? 'Custom' : `₦${p.extraOrdersPriceNGN.toLocaleString('en-US')}`)) as Cells },
  { label: 'Staff', cells: ['5', '15', 'Unlimited', 'Unlimited'] },
  { label: 'Products', cells: ['10', 'Unlimited', 'Unlimited', 'Unlimited'] },
  { label: 'Checkout forms', cells: ['5', 'Unlimited', 'Unlimited', 'Unlimited'] },
  { label: 'Delivery partners (agents and 3PLs)', cells: ['5', '25', 'Unlimited', 'Unlimited'] },
  { label: 'Stock locations', cells: ['2', 'Unlimited', 'Unlimited', 'Unlimited'] },
  { label: 'Businesses', cells: ['1', '1', '2', 'Custom'] },
  { label: 'AI agent credits a month', cells: ['100', '1,000', '3,000', 'Custom'] },
];

export const FEATURE_ROWS: PlanRow[] = [
  { label: 'Orders, checkout forms, customers', cells: ALL },
  { label: 'Call centre with auto-assign', cells: ALL },
  { label: 'Stock', cells: ALL },
  { label: 'Cash collection and leak alerts', cells: ALL },
  { label: 'AI agent: answers questions', cells: ALL },
  { label: 'AI agent: does tasks after you approve', soon: true, cells: ALL },
  { label: 'SMS and email', cells: ALL },
  { label: 'Reports and export', cells: ALL },
  { label: 'WhatsApp', cells: ['Add-on ₦5,000', '1 number', '3 numbers', 'Custom'] },
  { label: 'Auto-confirm and workflows', cells: FROM_GROWTH },
  { label: 'Bookkeeping', cells: FROM_GROWTH },
  { label: 'Meta ad tracking', cells: FROM_GROWTH },
  { label: 'Targets, leaderboard, commissions', cells: FROM_GROWTH },
  { label: 'Delivery partner phone app', soon: true, cells: FROM_GROWTH },
  { label: 'Connect your own AI (MCP) and API', cells: FROM_SCALE },
  { label: 'Custom roles and audit log', cells: FROM_SCALE },
  { label: 'Support', cells: ['Standard', 'Standard', 'Priority', 'Dedicated manager'] },
];

export const TERMS: { title: string; text: string }[] = [
  { title: 'Free trial', text: `${TRIAL_DAYS} days with full access. No card to start.` },
  { title: 'Pay yearly', text: 'Pay for 10 months and get 12.' },
  { title: 'Extra orders', text: 'We never block an order. Extra orders are charged in blocks of 1,000 at the price of your plan.' },
  { title: 'Payment', text: 'Paystack, by card or bank transfer.' },
];
