import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import express from 'express';
import request from 'supertest';
import { isUploadedFileUrl } from '../../utils/uploadedFileUrl';

jest.mock('../../controllers/agentReconciliationController', () => ({
  __esModule: true,
  default: new Proxy({}, { get: () => (_req: any, res: any) => res.status(201).json({ ok: true }) }),
}));
jest.mock('../../middleware/auth', () => ({
  authenticate: (_req: any, _res: any, next: any) => next(),
  requireRole: () => (_req: any, _res: any, next: any) => next(),
}));
jest.mock('../../middleware/tenantRateLimiter', () => ({ tenantRateLimiter: (_req: any, _res: any, next: any) => next() }));
jest.mock('../../middleware/rateLimiter', () => ({ apiLimiter: (_req: any, _res: any, next: any) => next() }));

const R2 = 'https://img.r2-test.example';
let prevR2: string | undefined;

beforeEach(() => {
  prevR2 = process.env.R2_PUBLIC_URL;
  process.env.R2_PUBLIC_URL = R2;
});
afterEach(() => {
  if (prevR2 === undefined) delete process.env.R2_PUBLIC_URL;
  else process.env.R2_PUBLIC_URL = prevR2;
});

describe('isUploadedFileUrl', () => {
  it('accepts a local upload path and our storage URL', () => {
    expect(isUploadedFileUrl('/uploads/slip-1761500000000-123456789.jpg')).toBe(true);
    expect(isUploadedFileUrl(`${R2}/products/t1/slip-1.png`)).toBe(true);
    expect(isUploadedFileUrl(`${R2}/products/t1/slip-1.pdf`)).toBe(true);
  });

  it('rejects external hosts, ".." paths, bad extensions and non-strings', () => {
    expect(isUploadedFileUrl('https://evil.example/x.png')).toBe(false);
    expect(isUploadedFileUrl(`${R2}/products/../../x.png`)).toBe(false);
    expect(isUploadedFileUrl(`${R2}/products/t1/x.html`)).toBe(false);
    expect(isUploadedFileUrl('/uploads/../etc/x-1-2.png')).toBe(false);
    expect(isUploadedFileUrl('/uploads/x-1-2.html')).toBe(false);
    expect(isUploadedFileUrl(undefined)).toBe(false);
    expect(isUploadedFileUrl(42)).toBe(false);
  });

  it('rejects storage URLs while R2 is not configured', () => {
    delete process.env.R2_PUBLIC_URL;
    expect(isUploadedFileUrl(`${R2}/products/t1/slip-1.png`)).toBe(false);
  });
});

describe('POST /deposits receiptUrl validation', () => {
  const buildApp = () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const router = require('../../routes/agentReconciliationRoutes').default;
    const app = express();
    app.use(express.json());
    app.use('/api/agent-reconciliation', router);
    return app;
  };
  const body = (receiptUrl?: string) => ({
    amount: 100, depositMethod: 'bank_transfer', referenceNumber: 'REF1', ...(receiptUrl !== undefined && { receiptUrl }),
  });

  it.each([
    ['/uploads/slip-1761500000000-123456789.jpg'],
    [`${R2}/products/t1/slip-1.jpg`],
  ])('accepts %s', async (url) => {
    const res = await request(buildApp()).post('/api/agent-reconciliation/deposits').send(body(url));
    expect(res.status).toBe(201);
  });

  it('accepts a deposit without a receipt', async () => {
    const res = await request(buildApp()).post('/api/agent-reconciliation/deposits').send(body());
    expect(res.status).toBe(201);
  });

  it.each([
    ['https://evil.example/x.png'],
    [`${R2}/products/../../x.png`],
    [`${R2}/products/t1/x.html`],
    ['/uploads/slip-1-2.html'],
  ])('rejects %s with 400', async (url) => {
    const res = await request(buildApp()).post('/api/agent-reconciliation/deposits').send(body(url));
    expect(res.status).toBe(400);
  });
});
