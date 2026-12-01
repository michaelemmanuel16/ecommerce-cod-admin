import rateLimit from 'express-rate-limit';
import * as jwt from 'jsonwebtoken';
import type { Request } from 'express';

const isDevelopment = !process.env.NODE_ENV || process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test';
const trustProxy = process.env.NODE_ENV === 'production';

const commonSettings = {
  standardHeaders: true,
  legacyHeaders: false,
  validate: {
    trustProxy,
    xForwardedForHeader: false
  }
};

// SECURITY: Never fully disable rate limiting — use higher limits in dev instead of a passthrough.
// This prevents accidental exposure if NODE_ENV is unset in production.
export const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: isDevelopment ? 1000 : 40, // Strict in production (40/15min), relaxed in dev
  message: { message: 'Too many authentication attempts, please try again later' },
  ...commonSettings
});

// SECURITY: Very strict rate limit for tenant registration to prevent abuse.
export const registrationLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: isDevelopment ? 100 : 5, // 5 registrations per 15min per IP in production
  message: { message: 'Too many registration attempts, please try again later' },
  ...commonSettings
});

// Change password: 5 failed tries per 15 minutes for each signed-in user (F-1223).
// Not relaxed in dev or test, and a successful change does not use up the budget.
export const changePasswordLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 5,
  skipSuccessfulRequests: true,
  keyGenerator: (req: any) => `user:${req.user?.id ?? 'anon'}`,
  message: { message: 'Too many password attempts, please try again later' },
  ...commonSettings
});

/** The user id of a valid access token on the request, else null (the same check `authenticate` makes, only to pick a budget). */
const signedInUserId = (req: Request): number | null => {
  const header = req.headers.authorization;
  const secret = process.env.JWT_SECRET;
  if (!header?.startsWith('Bearer ') || !secret) return null;
  try {
    const decoded = jwt.verify(header.substring(7), secret) as { id?: unknown };
    return typeof decoded.id === 'number' ? decoded.id : null;
  } catch {
    return null;
  }
};

/** A signed-in person's budget: 6000 calls per 15 minutes (400 a minute). One page opens 20 to 40 calls, so fast clicking never reaches it. */
export const SIGNED_IN_API_LIMIT = 6000;
/** A caller with no valid token (public pages, bots): 500 per 15 minutes per client IP. */
export const ANONYMOUS_API_LIMIT = 500;

// Signed-in calls are counted per person, not per IP: people behind one office or carrier IP do not share a budget.
export const apiLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: (req) => (isDevelopment ? 50000 : signedInUserId(req) !== null ? SIGNED_IN_API_LIMIT : ANONYMOUS_API_LIMIT),
  keyGenerator: (req) => {
    const id = signedInUserId(req);
    return id !== null ? `user:${id}` : `ip:${req.ip ?? 'unknown'}`;
  },
  message: { message: 'Too many requests, please try again later' },
  ...commonSettings
});

export const webhookLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: isDevelopment ? 10000 : 100,
  message: { message: 'Too many webhook requests, please try again later' },
  ...commonSettings
});

// Higher limit for WhatsApp webhooks — Meta sends bursts of status callbacks
// (sent/delivered/read per message). 1000/15min handles ~300 messages worth of callbacks.
export const whatsappWebhookLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: isDevelopment ? 10000 : 1000,
  message: { message: 'Too many webhook requests' },
  ...commonSettings
});

// Workflow webhook trigger (M9-T22): 60 calls a minute per token (the token is the route param). The same in every
// environment: the budget is part of the contract, not a dev convenience.
export const workflowHookLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 60,
  message: { message: 'Too many calls for this workflow webhook, please slow down' },
  keyGenerator: (req) => String(req.params.token ?? 'unknown'),
  ...commonSettings
});

export const healthLimiter = rateLimit({
  windowMs: 60 * 1000, // 1 minute
  max: isDevelopment ? 1000 : 30, // Relaxed for development
  message: { message: 'Too many health check requests' },
  ...commonSettings
});

// Public, unauthenticated lookups: cap each IP at 30 per 15 minutes (very restrictive).
// Each limiter is its own instance, so one endpoint's traffic never uses up another's budget.
const publicLookupLimiter = (message: string, max = 30) => rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: isDevelopment ? 5000 : max, // Relaxed for development
  message: { message },
  ...commonSettings
});

// Prevent brute force order tracking lookups
export const publicOrderLimiter = publicLookupLimiter('Too many order tracking attempts. Please try again later.');

// Digital download links are guessable only by token, but a leaked link can be hammered
export const publicDownloadLimiter = publicLookupLimiter('Too many download attempts. Please try again later.');

// The payment callback page asks every 5 seconds for up to 5 minutes (60 calls) plus reloads, and many buyers share one carrier
// IP, so it gets its own, larger budget: 120 per 15 minutes per IP in production. The reference is an unguessable secret and
// the answer carries no customer data, so a bigger budget is safe (F-403).
export const publicVerifyLimiter = publicLookupLimiter('Too many payment checks. Please try again in a few minutes.', 120);
