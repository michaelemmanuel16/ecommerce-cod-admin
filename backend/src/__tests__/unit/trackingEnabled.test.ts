import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';

jest.mock('../../utils/logger', () => ({ info: jest.fn(), error: jest.fn(), warn: jest.fn() }));

import { prismaMock } from '../mocks/prisma.mock';
import { metaCapiService } from '../../services/metaCapiService';
import { sendPendingCapiEvents } from '../../services/metaCapiEventSender';
import { writeCapiEventRows } from '../../services/metaCapiEventRows';
import { trackingEnabled } from '../../utils/trackingEnabled';

// Pre-launch D1: staging (NODE_ENV=production, APP_ENV=staging) and local dev must never reach the live pixel or CAPI.
const saved = { NODE_ENV: process.env.NODE_ENV, APP_ENV: process.env.APP_ENV };
const setEnv = (nodeEnv: string, appEnv?: string) => {
  process.env.NODE_ENV = nodeEnv;
  if (appEnv === undefined) delete process.env.APP_ENV; else process.env.APP_ENV = appEnv;
};
let fetchMock: jest.Mock;

beforeEach(() => {
  jest.clearAllMocks();
  fetchMock = jest.fn(async () => ({ ok: true, text: async () => '' })) as any;
  (global as any).fetch = fetchMock;
});
afterEach(() => {
  process.env.NODE_ENV = saved.NODE_ENV;
  if (saved.APP_ENV === undefined) delete process.env.APP_ENV; else process.env.APP_ENV = saved.APP_ENV;
});

describe('trackingEnabled', () => {
  it('is on in production with no APP_ENV (the real app), off on staging and in local development', () => {
    setEnv('production');
    expect(trackingEnabled()).toBe(true);
    setEnv('production', 'staging');
    expect(trackingEnabled()).toBe(false);
    setEnv('development');
    expect(trackingEnabled()).toBe(false);
  });
});

describe('writeCapiEventRows', () => {
  const order = { id: 9, tenantId: 't1', attributionQuality: 'good' };
  const fakeTx = () => ({ metaCapiEvent: { createMany: jest.fn(async () => ({ count: 1 })) } });

  it('writes the row when tracking is on (NODE_ENV=test counts as on)', async () => {
    const tx = fakeTx();
    await writeCapiEventRows(tx as any, order, 'OrderConfirmed', new Date());
    expect(tx.metaCapiEvent.createMany).toHaveBeenCalledTimes(1);
  });

  it('writes no row on staging, so no pending rows pile up', async () => {
    setEnv('production', 'staging');
    const tx = fakeTx();
    await writeCapiEventRows(tx as any, order, 'OrderConfirmed', new Date());
    expect(tx.metaCapiEvent.createMany).not.toHaveBeenCalled();
  });
});

describe('CAPI on staging', () => {
  const form = { productId: 7, currency: 'GHS', country: 'Ghana', pixelConfig: { facebookPixelId: '1234567890' }, metaCapiAccessToken: 'token-abc', metaCapiTestEventCode: null };

  it('sends no InitiateCheckout and no Purchase; the same call on production sends', async () => {
    (prismaMock.checkoutForm.findFirst as any).mockResolvedValue(form);
    const fire = () => metaCapiService.fireCapiInitiateCheckoutEvent({ slug: 's', eventId: 'e', fbp: 'fb.1.9.p', clientIpAddress: '10.0.0.9', clientUserAgent: 'UA/1' });

    setEnv('production', 'staging');
    await fire();
    await metaCapiService.fireCapiPurchaseEvent(42);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(prismaMock.checkoutForm.findFirst).not.toHaveBeenCalled();
    expect(prismaMock.order.findUnique).not.toHaveBeenCalled();

    setEnv('production');
    await fire();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('the outbox sender leaves its rows alone on staging', async () => {
    setEnv('production', 'staging');
    const summary = await sendPendingCapiEvents('tenant-1');
    expect(summary).toEqual({ sent: 0, failed: 0, retrying: 0, skipped: 0 });
    expect(prismaMock.metaCapiEvent.findMany).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
