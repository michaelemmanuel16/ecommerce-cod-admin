import Bull from 'bull';
import { JOB_RETENTION } from './jobRetention';
import logger from '../utils/logger';
import { forEachTenant } from '../utils/tenantLoop';
import { expireAiActions } from '../services/aiActionService';

const redisConfig = {
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
    password: process.env.REDIS_PASSWORD,
};

// M12-T02: its own small queue, like the connection event cleanup, so other queues keep clearing their own repeat jobs
export const aiActionQueue = process.env.NODE_ENV === 'test'
    ? ({
        process: () => { },
        on: () => { },
        add: () => { },
        close: () => Promise.resolve(),
    } as any)
    : new Bull('ai-action-expiry', {
        redis: redisConfig,
        defaultJobOptions: { ...JOB_RETENTION, attempts: 3, backoff: { type: 'exponential', delay: 5000 } },
    });

// Proposed for more than 24 h -> expired; confirmed for more than 15 min -> failed. Once per tenant, each in its own tenant context.
export const processExpireAiActions = async () => {
    let expired = 0;
    let stuck = 0;
    try {
        await forEachTenant('AI action expiry', async () => {
            const result = await expireAiActions();
            expired += result.expired;
            stuck += result.stuck;
        });
        if (expired || stuck) logger.info(`AI action expiry: ${expired} expired, ${stuck} stuck confirmed set to failed.`);
    } catch (error: any) {
        logger.error('AI action expiry job failed:', error.message);
        throw error;
    }
};
aiActionQueue.process('expire-ai-actions', processExpireAiActions);

export const setupAiActionCron = async () => {
    if (process.env.NODE_ENV === 'test') return;

    const repeatableJobs = await aiActionQueue.getRepeatableJobs();
    for (const job of repeatableJobs) {
        await aiActionQueue.removeRepeatableByKey(job.key);
    }
    await aiActionQueue.add('expire-ai-actions', {}, { repeat: { cron: '5 * * * *' } });
    logger.info('AI action expiry cron scheduled (hourly, at minute 5).');
};

aiActionQueue.on('failed', (job: Bull.Job | undefined, err: Error) => {
    logger.error(`AI action expiry job ${job?.id} failed:`, err);
});

export default aiActionQueue;
