/**
 * How many finished Bull jobs stay in Redis. Without this every finished job is kept
 * forever and fills Redis (prod had 26k completed financial-reconciliation jobs).
 * Spread into a queue's `defaultJobOptions`; per-add options still override key by key.
 */
export const JOB_RETENTION = { removeOnComplete: 100, removeOnFail: 500 } as const;

/**
 * For queues that use a fixed jobId to block duplicates (workflow-execution, email-campaign):
 * a finished job record is what blocks a repeat add, so keep it for at least 24 hours.
 */
export const JOB_RETENTION_DEDUP = {
  removeOnComplete: { age: 24 * 60 * 60, count: 5000 },
  removeOnFail: { age: 24 * 60 * 60, count: 5000 },
} as const;
