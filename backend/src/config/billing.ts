/** Canonical plan names — must match the `name` column in the `plans` table. */
export const PLAN_NAMES = {
  FREE: 'free',
  STARTER: 'starter',
  GROWTH: 'growth',
  SCALE: 'scale',
  ENTERPRISE: 'enterprise',
  // Legacy GHS tier, deactivated by MAN-61 (kept for FK/history).
  PRO: 'pro',
} as const;

export type PlanName = (typeof PLAN_NAMES)[keyof typeof PLAN_NAMES];

/** Self-serve paid tiers a tenant can register onto via pricing-first signup. */
export const SELF_SERVE_PLAN_NAMES: PlanName[] = [PLAN_NAMES.STARTER, PLAN_NAMES.GROWTH, PLAN_NAMES.SCALE];

/** Length of the free trial a new seller gets at signup: full access, no card. */
export const TRIAL_DAYS = 7;

/** When a trial that starts at `from` ends. */
export const trialEndFrom = (from: Date): Date => new Date(from.getTime() + TRIAL_DAYS * 24 * 60 * 60 * 1000);

/** Subscription lifecycle statuses stored on Tenant.subscriptionStatus. */
export const SUBSCRIPTION_STATUS = {
  ACTIVE: 'active',
  TRIALING: 'trialing', // signed up on a plan, inside or past Tenant.trialEndsAt, not paid yet; nothing is blocked
  PENDING: 'pending', // registered without a plan, or before the trial existed; awaiting first successful charge
  PAST_DUE: 'past_due',
  CANCELLED: 'cancelled',
  SUSPENDED: 'suspended', // admin-suspended (platform tenant screen)
} as const;

export type SubscriptionStatus = (typeof SUBSCRIPTION_STATUS)[keyof typeof SUBSCRIPTION_STATUS];
