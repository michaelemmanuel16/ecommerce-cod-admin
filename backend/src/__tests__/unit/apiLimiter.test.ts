import { describe, it, expect, jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { generateAccessToken } from '../../utils/jwt';

describe('apiLimiter budgets', () => {
  it('counts a signed-in person on their own and gives them the larger budget', async () => {
    // The limiter reads NODE_ENV when it loads; the production budgets are the ones under test.
    const before = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    let limiter: any;
    let limits: { SIGNED_IN_API_LIMIT: number; ANONYMOUS_API_LIMIT: number };
    jest.isolateModules(() => {
      const mod = require('../../middleware/rateLimiter');
      limiter = mod.apiLimiter;
      limits = mod;
    });
    process.env.NODE_ENV = before;
    expect(limits!.SIGNED_IN_API_LIMIT).toBeGreaterThanOrEqual(5000);

    const app = express();
    app.use(limiter);
    app.get('/x', (_req, res) => { res.json({ ok: true }); });
    const token = generateAccessToken({ id: 7, email: 'a@b.c', role: 'admin', tenantId: 't' } as any);

    const signed = await request(app).get('/x').set('Authorization', `Bearer ${token}`);
    expect(Number(signed.headers['ratelimit-limit'])).toBe(limits!.SIGNED_IN_API_LIMIT);
    const anon = await request(app).get('/x');
    expect(Number(anon.headers['ratelimit-limit'])).toBe(limits!.ANONYMOUS_API_LIMIT);
    const forged = await request(app).get('/x').set('Authorization', 'Bearer not-a-token');
    expect(Number(forged.headers['ratelimit-limit'])).toBe(limits!.ANONYMOUS_API_LIMIT);
  });
});
