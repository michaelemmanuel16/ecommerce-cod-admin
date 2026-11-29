import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import { parseExpression } from 'cron-parser';

// M8b-T07 (COD-202): the repeat rule and the tenant loop.

const mockAdd = jest.fn<(...a: any[]) => any>();
const mockRemove = jest.fn<(...a: any[]) => any>();
let processName: string;
let processCallback: (...args: any[]) => Promise<void>;
let purgeCallback: (...args: any[]) => Promise<void>;
jest.mock('bull', () => jest.fn().mockImplementation(() => ({
  process: jest.fn((name: string, cb: any) => {
    if (name === 'purge-meta-capi-events') { purgeCallback = cb; } else { processName = name; processCallback = cb; }
  }),
  on: jest.fn(),
  add: (...a: any[]) => mockAdd(...a),
  close: jest.fn(),
  getRepeatableJobs: jest.fn(),
  removeRepeatableByKey: (...a: any[]) => mockRemove(...a),
})));

// The queue builds a real Bull queue only outside the test environment
const originalEnv = process.env.NODE_ENV;
process.env.NODE_ENV = 'production';

import '../mocks/logger.mock';
import { prismaMock } from '../mocks/prisma.mock';
import { getTenantId } from '../../utils/tenantContext';

const mockSend = jest.fn<(tenantId: string) => Promise<unknown>>();
const mockPurge = jest.fn<(tenantId: string) => Promise<unknown>>();
const mockClear = jest.fn<(tenantId: string) => Promise<unknown>>();
jest.mock('../../services/metaCapiEventSender', () => ({
  sendPendingCapiEvents: (t: string) => mockSend(t),
  purgeOldCapiEvents: (t: string) => mockPurge(t),
  clearOldBuyerNetworkData: (t: string) => mockClear(t),
}));

import { setupMetaCapiEventCron, META_CAPI_EVENT_REPEAT, metaCapiEventQueue } from '../../queues/metaCapiEventQueue';

process.env.NODE_ENV = originalEnv;

describe('metaCapiEventQueue', () => {
  beforeEach(() => jest.clearAllMocks());

  it('registers a repeat job every 5 minutes and removes the old repeat key first', async () => {
    (metaCapiEventQueue.getRepeatableJobs as any).mockResolvedValue([{ key: 'old-key' }]);
    process.env.NODE_ENV = 'production';
    await setupMetaCapiEventCron();
    process.env.NODE_ENV = originalEnv;
    expect(mockRemove).toHaveBeenCalledWith('old-key');
    expect(mockAdd).toHaveBeenCalledWith('send-meta-capi-events', {}, { repeat: { cron: '*/5 * * * *' } });
    expect(mockAdd).toHaveBeenCalledWith('purge-meta-capi-events', {}, { repeat: { cron: '30 3 * * *' } });
    expect(processName).toBe('send-meta-capi-events');
  });

  it('the cron fires every 5 minutes', () => {
    const next = (from: string) => parseExpression(META_CAPI_EVENT_REPEAT.cron, { currentDate: new Date(from) }).next().toDate();
    expect(next('2026-11-11T10:01:00Z')).toEqual(new Date('2026-11-11T10:05:00Z'));
    expect(next('2026-11-11T10:05:00Z')).toEqual(new Date('2026-11-11T10:10:00Z'));
  });

  it('runs the sender once per tenant, inside that tenant', async () => {
    (prismaMock.tenant.findMany as any).mockResolvedValue([{ id: 't1' }, { id: 't2' }]);
    const seen: string[] = [];
    mockSend.mockImplementation(async (t) => { seen.push(`${t}:${getTenantId()}`); return {}; });
    await processCallback();
    expect(seen).toEqual(['t1:t1', 't2:t2']);
  });

  it('a failing tenant does not stop the next tenant (the job still ends failed)', async () => {
    (prismaMock.tenant.findMany as any).mockResolvedValue([{ id: 't1' }, { id: 't2' }]);
    mockSend.mockRejectedValueOnce(new Error('db down'));
    mockSend.mockResolvedValue({});
    await expect(processCallback()).rejects.toThrow(/failed for 1\/2 tenants/);
    expect(mockSend.mock.calls.map((c) => c[0])).toEqual(['t1', 't2']);
  });

  it('the daily purge runs once per tenant, inside that tenant', async () => {
    (prismaMock.tenant.findMany as any).mockResolvedValue([{ id: 't1' }, { id: 't2' }]);
    const seen: string[] = [];
    mockPurge.mockImplementation(async (t) => { seen.push(`${t}:${getTenantId()}`); return 0; });
    await purgeCallback();
    expect(seen).toEqual(['t1:t1', 't2:t2']);
  });

  it('the daily purge also clears buyer network data per tenant, and one failing step does not stop the other', async () => {
    (prismaMock.tenant.findMany as any).mockResolvedValue([{ id: 't1' }, { id: 't2' }]);
    mockPurge.mockResolvedValue(0);
    mockClear.mockResolvedValue({ orders: 0, submissions: 0 });
    await purgeCallback();
    expect(mockPurge.mock.calls.map((c) => c[0])).toEqual(['t1', 't2']);
    expect(mockClear.mock.calls.map((c) => c[0])).toEqual(['t1', 't2']);

    jest.clearAllMocks();
    mockPurge.mockRejectedValue(new Error('purge down'));
    mockClear.mockResolvedValue({ orders: 0, submissions: 0 });
    await expect(purgeCallback()).rejects.toThrow(/failed for 2\/2 tenants/);
    expect(mockClear).toHaveBeenCalledTimes(2);
  });
});
