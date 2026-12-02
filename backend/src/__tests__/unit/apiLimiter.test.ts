import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { generateAccessToken } from '../../utils/jwt';

const sessions = new Set<number>();
const activeUsers = new Set<number>();
jest.mock('../../utils/prisma', () => ({
  prismaBase: {
    userSession: { findFirst: async ({ where }: any) => (sessions.has(where.id) ? { id: where.id } : null) },
    user: { findFirst: async ({ where }: any) => (activeUsers.has(where.id) ? { id: where.id } : null) },
  },
}));

// The limiter reads NODE_ENV when it loads; the production budgets are the ones under test.
function load(budgets: { signedIn: number; anonymous: number; ipCeiling: number }) {
  const before = process.env.NODE_ENV;
  process.env.NODE_ENV = 'production';
  let mod: any;
  jest.isolateModules(() => { mod = require('../../middleware/rateLimiter'); });
  process.env.NODE_ENV = before;
  const app = express();
  app.set('trust proxy', true);
  app.use(mod.makeApiLimiter(budgets));
  app.get('/x', (_req, res) => { res.json({ ok: true }); });
  return { app, mod };
}
const token = (id: number, sid?: number) => generateAccessToken({ id, email: 'a@b.c', role: 'admin', tenantId: 't', ...(sid !== undefined && { sid }) } as any);
const get = (app: express.Express, auth?: string, ip = '203.0.113.1') =>
  request(app).get('/x').set('X-Forwarded-For', ip).set(auth ? { Authorization: `Bearer ${auth}` } : {});

describe('apiLimiter budgets', () => {
  beforeEach(() => { sessions.clear(); activeUsers.clear(); });

  it('a live session of an active user gets the per-person budget (not the IP one); normal use stays under it', async () => {
    const { app, mod } = load({ signedIn: 5, anonymous: 2, ipCeiling: 20000 });
    sessions.add(11); activeUsers.add(7);
    const codes: number[] = [];
    for (let i = 0; i < 6; i++) codes.push((await get(app, token(7, 11))).status);
    expect(codes).toEqual([200, 200, 200, 200, 200, 429]);
    expect(mod.SIGNED_IN_API_LIMIT).toBe(6000);
    expect(mod.IP_CEILING_API_LIMIT).toBe(20000);
  });

  it('a revoked session, a deactivated user, a token with no session id and a bad token all get the small IP budget', async () => {
    const { app } = load({ signedIn: 50, anonymous: 2, ipCeiling: 20000 });
    activeUsers.add(7); sessions.add(12);
    const cases: Array<[string, string]> = [
      ['revoked', token(7, 99)],            // no session row
      ['deactivated', token(8, 12)],        // session row, user not active
      ['no sid', token(7)],
      ['bad token', 'not-a-token'],
    ];
    for (const [i, [name, t]] of cases.entries()) {
      const ip = `203.0.113.${100 + i}`;
      const codes = [(await get(app, t, ip)).status, (await get(app, t, ip)).status, (await get(app, t, ip)).status];
      expect([name, codes]).toEqual([name, [200, 200, 429]]);
    }
  });

  it('many dead tokens from one IP share the one IP budget', async () => {
    const { app } = load({ signedIn: 6000, anonymous: 3, ipCeiling: 20000 });
    const codes: number[] = [];
    for (let i = 0; i < 5; i++) codes.push((await get(app, token(100 + i, 900 + i), '198.51.100.9')).status);
    expect(codes).toEqual([200, 200, 200, 429, 429]);
  });

  it('the per-IP ceiling trips across two live users from one IP, and not for another IP', async () => {
    const { app } = load({ signedIn: 6000, anonymous: 500, ipCeiling: 4 });
    sessions.add(1); sessions.add(2); activeUsers.add(1); activeUsers.add(2);
    const codes: number[] = [];
    for (const [u, s] of [[1, 1], [2, 2], [1, 1], [2, 2], [1, 1]]) codes.push((await get(app, token(u, s), '192.0.2.50')).status);
    expect(codes).toEqual([200, 200, 200, 200, 429]);
    expect((await get(app, token(1, 1), '192.0.2.51')).status).toBe(200);
  });
});

describe('live session cache trimming', () => {
  const fill = (n: number, at: number, prefix: string) => {
    const m = new Map<string, { live: boolean; at: number }>();
    for (let i = 0; i < n; i++) m.set(`${prefix}${i}`, { live: true, at });
    return m;
  };

  it('does nothing while under the cap', () => {
    const { mod } = load({ signedIn: 5, anonymous: 2, ipCeiling: 20000 });
    const cache = fill(3, 0, 'a');
    mod.trimLiveCache(cache, 1_000_000, 5);
    expect(cache.size).toBe(3);
  });

  it('drops only the expired entries first and keeps the fresh ones (no stampede)', () => {
    const { mod } = load({ signedIn: 5, anonymous: 2, ipCeiling: 20000 });
    const now = 1_000_000;
    const cache = fill(4, now - 31_000, 'old'); // expired (age >= 30s)
    for (const [k, v] of fill(4, now - 1_000, 'new')) cache.set(k, v);
    mod.trimLiveCache(cache, now, 6);
    expect([...cache.keys()]).toEqual(['new0', 'new1', 'new2', 'new3']);
  });

  it('when still over the cap after the expired are gone, drops the oldest until under it', () => {
    const { mod } = load({ signedIn: 5, anonymous: 2, ipCeiling: 20000 });
    const now = 1_000_000;
    const cache = fill(8, now - 1_000, 'f'); // none expired
    mod.trimLiveCache(cache, now, 5);
    expect(cache.size).toBe(5);
    expect([...cache.keys()]).toEqual(['f3', 'f4', 'f5', 'f6', 'f7']);
  });
});
