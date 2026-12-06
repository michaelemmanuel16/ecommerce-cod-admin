import rateLimit from 'express-rate-limit';
import * as jwt from 'jsonwebtoken';
import type { NextFunction, Request, Response } from 'express';
import { prismaBase } from '../utils/prisma';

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

// Landing-page contact form: 5 messages an hour per IP in production, relaxed in dev and test.
export const contactLimiter = rateLimit({
  windowMs: 60 * 60 * 1000, // 1 hour
  max: isDevelopment ? 1000 : 5,
  message: { message: 'Too many messages from this address. Please try again later.' },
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

/** How long a "this session is live" answer is reused, so the check is not one database read per call. */
const LIVE_CACHE_MS = 30_000;
const liveCache = new Map<string, { live: boolean; at: number }>();

export const LIVE_CACHE_MAX = 5000;

/**
 * Keeps the cache under its cap without a stampede: drop the expired entries first, and only when it is still over the cap
 * drop the oldest ones (Map keeps insertion order, oldest first) until it is back under.
 */
export function trimLiveCache(cache: Map<string, { live: boolean; at: number }>, now: number, max = LIVE_CACHE_MAX): void {
  if (cache.size <= max) return;
  for (const [key, entry] of cache) if (now - entry.at >= LIVE_CACHE_MS) cache.delete(key);
  for (const key of cache.keys()) {
    if (cache.size <= max) break;
    cache.delete(key);
  }
}

/**
 * The user id behind the request when it carries a valid access token for a LIVE session of an ACTIVE user, else null.
 * A token that passes `jwt.verify` alone is not enough (a logged-out or revoked session, a deactivated user, or a token without a
 * session id would otherwise get the large per-person budget): the session row must still exist and the user must be active,
 * the same facts `authenticate` relies on. Such a caller falls back to the per-IP budget.
 */
async function liveUserId(req: Request): Promise<number | null> {
  const header = req.headers.authorization;
  const secret = process.env.JWT_SECRET;
  if (!header?.startsWith('Bearer ') || !secret) return null;
  let claims: { id?: unknown; sid?: unknown; tenantId?: unknown };
  try {
    claims = jwt.verify(header.substring(7), secret) as typeof claims;
  } catch {
    return null;
  }
  if (typeof claims.id !== 'number' || typeof claims.sid !== 'number') return null;
  const key = `${claims.id}:${claims.sid}`;
  const hit = liveCache.get(key);
  if (hit && Date.now() - hit.at < LIVE_CACHE_MS) return hit.live ? claims.id : null;
  let live = false;
  try {
    const [session, user] = await Promise.all([
      prismaBase.userSession.findFirst({ where: { id: claims.sid, userId: claims.id }, select: { id: true } }),
      prismaBase.user.findFirst({ where: { id: claims.id, isActive: true, deletedAt: null }, select: { id: true } }),
    ]);
    live = session !== null && user !== null;
  } catch {
    live = false; // a database problem never widens a budget
  }
  trimLiveCache(liveCache, Date.now());
  liveCache.set(key, { live, at: Date.now() });
  return live ? claims.id : null;
}

/** For tests: forget the cached session answers. */
export const clearLiveSessionCache = (): void => liveCache.clear();

/** A signed-in person's budget: 6000 calls per 15 minutes (400 a minute). One page opens 20 to 40 calls, so fast clicking never reaches it. */
export const SIGNED_IN_API_LIMIT = 6000;
/** A caller with no live session (public pages, bots, a revoked or stolen token): 500 per 15 minutes per client IP. */
export const ANONYMOUS_API_LIMIT = 500;
/** Every call from one client IP, whoever signs in: 20000 per 15 minutes (about 22 a second, enough for ten people clicking fast from one office). */
export const IP_CEILING_API_LIMIT = 20000;

/** The live user lookup is run once per request: `max` and `keyGenerator` both ask for it. Memoised for the life of one request object only. */
type WithLiveUser = Request & { _liveUserId?: Promise<number | null> };
const memoLiveUserId = (req: Request): Promise<number | null> => ((req as WithLiveUser)._liveUserId ??= liveUserId(req));

interface ApiBudgets { signedIn: number; anonymous: number; ipCeiling: number }

/**
 * The API limiter in two parts. Part one counts a person with a live session on their own (`user:`), and everyone else per client
 * IP at the small budget. Part two is a ceiling on every call from one IP, so many tokens from one address cannot multiply the budget.
 */
export function makeApiLimiter(budgets: ApiBudgets) {
  const perCaller = rateLimit({
    windowMs: 15 * 60 * 1000, // 15 minutes
    max: async (req) => (isDevelopment ? 50000 : (await memoLiveUserId(req)) !== null ? budgets.signedIn : budgets.anonymous),
    keyGenerator: async (req) => {
      const id = await memoLiveUserId(req);
      return id !== null ? `user:${id}` : `ip:${req.ip ?? 'unknown'}`;
    },
    message: { message: 'Too many requests, please try again later' },
    ...commonSettings
  });
  const perIp = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: isDevelopment ? 50000 : budgets.ipCeiling,
    keyGenerator: (req) => `ceiling:${req.ip ?? 'unknown'}`,
    message: { message: 'Too many requests, please try again later' },
    ...commonSettings
  });
  return (req: Request, res: Response, next: NextFunction) => {
    perCaller(req, res, (err?: unknown) => (err ? next(err) : perIp(req, res, next)));
  };
}

export const apiLimiter = makeApiLimiter({ signedIn: SIGNED_IN_API_LIMIT, anonymous: ANONYMOUS_API_LIMIT, ipCeiling: IP_CEILING_API_LIMIT });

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
