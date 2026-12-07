import { describe, it, expect, jest } from '@jest/globals';

// Capture every Bull queue's constructor options. Non-test NODE_ENV so the real Bull path runs.
const bullCalls: Array<{ name: string; opts: any }> = [];
jest.mock('bull', () =>
  jest.fn().mockImplementation((name: any, opts: any) => {
    bullCalls.push({ name, opts });
    return {
      process: jest.fn(), on: jest.fn(), add: jest.fn(),
      close: jest.fn(), getRepeatableJobs: jest.fn(), removeRepeatableByKey: jest.fn(),
    };
  })
);
jest.mock('../../server', () => ({ io: { emit: jest.fn(), to: jest.fn().mockReturnThis() } }));

import { JOB_RETENTION, JOB_RETENTION_DEDUP } from '../../queues/jobRetention';

describe('queue job retention', () => {
  it('shared constant bounds completed and failed jobs', () => {
    expect(JOB_RETENTION.removeOnComplete).toBe(100);
    expect(JOB_RETENTION.removeOnFail).toBe(500);
  });

  it('fixed-jobId queues keep finished jobs for at least 24 hours', () => {
    expect(JOB_RETENTION_DEDUP.removeOnComplete.age).toBeGreaterThanOrEqual(86400);
    expect(JOB_RETENTION_DEDUP.removeOnFail.age).toBeGreaterThanOrEqual(86400);
  });

  it('every Bull queue with defaultJobOptions keeps only a bounded number of finished jobs', () => {
    const original = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      jest.isolateModules(() => {
        [
          'agingQueue', 'aiActionQueue', 'connectionEventCleanupQueue', 'emailCampaignQueue',
          'financialReconciliationQueue', 'fxRateQueue', 'ledgerCheckQueue', 'messageCleanupQueue',
          'metaCapiEventQueue', 'metaPullQueue', 'pendingCheckoutCleanupQueue', 'periodCloseQueue',
          'reminderQueue', 'stockCheckQueue', 'workflowQueue',
        ].forEach((m) => require(`../../queues/${m}`));
      });
    } finally {
      process.env.NODE_ENV = original;
    }

    expect(bullCalls.length).toBeGreaterThanOrEqual(15);
    for (const { name, opts } of bullCalls) {
      const d = opts.defaultJobOptions;
      expect({ name, hasDefaults: !!d }).toEqual({ name, hasDefaults: true });
      for (const key of ['removeOnComplete', 'removeOnFail']) {
        const v = d[key];
        const bounded = v === true || (typeof v === 'number' && v > 0 && v <= 1000)
          || (typeof v === 'object' && v.count > 0 && v.age > 0);
        expect({ name, key, bounded }).toEqual({ name, key, bounded: true });
      }
    }

    const dedup = ['workflow-execution', 'email-campaign'];
    for (const name of dedup) {
      const call = bullCalls.find((c) => c.name === name);
      expect(call?.opts.defaultJobOptions.removeOnComplete).toEqual(JOB_RETENTION_DEDUP.removeOnComplete);
    }
  });
});
