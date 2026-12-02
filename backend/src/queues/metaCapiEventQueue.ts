import Bull from 'bull';
import logger from '../utils/logger';
import { forEachTenant } from '../utils/tenantLoop';
import { sendPendingCapiEvents, purgeOldCapiEvents, clearOldBuyerNetworkData } from '../services/metaCapiEventSender';

const redisConfig = {
    host: process.env.REDIS_HOST || 'localhost',
    port: parseInt(process.env.REDIS_PORT || '6379', 10),
    password: process.env.REDIS_PASSWORD,
};

export const metaCapiEventQueue = process.env.NODE_ENV === 'test'
    ? ({
        process: () => { },
        on: () => { },
        add: () => { },
        close: () => Promise.resolve(),
    } as any)
    : new Bull('meta-capi-events', {
        redis: redisConfig,
        defaultJobOptions: { attempts: 1, removeOnComplete: true, removeOnFail: 100 },
    });

// Every 5 minutes
export const META_CAPI_EVENT_REPEAT = { cron: '*/5 * * * *' };

// M8b-T07 (COD-202): once per tenant, send the due OrderConfirmed / OrderDelivered rows to Meta.
export const processMetaCapiEvents = async () => {
    // One clock for the whole run, so every tenant gets the same "too old" and "retry due" cutoff
    const now = new Date();
    await forEachTenant('Meta CAPI event sender', async (tenantId) => {
        await sendPendingCapiEvents(tenantId, now);
    });
};
metaCapiEventQueue.process('send-meta-capi-events', processMetaCapiEvents);

// COD-226: once a day (03:30) purge the old final outbox rows. A second repeat job on the same queue.
export const META_CAPI_PURGE_REPEAT = { cron: '30 3 * * *' };
export const processMetaCapiPurge = async () => {
    await forEachTenant('Meta CAPI outbox purge', async (tenantId) => {
        // One failing step must not stop the other for this tenant; the job still ends failed so it shows in the queue.
        let failed: unknown;
        try { await purgeOldCapiEvents(tenantId); } catch (err) { failed = err; logger.error('Meta CAPI outbox purge failed', { tenantId, err }); }
        try { await clearOldBuyerNetworkData(tenantId); } catch (err) { failed ??= err; logger.error('Buyer network data clear failed', { tenantId, err }); }
        if (failed) throw failed;
    });
};
metaCapiEventQueue.process('purge-meta-capi-events', processMetaCapiPurge);

export const setupMetaCapiEventCron = async () => {
    if (process.env.NODE_ENV === 'test') return;

    // Remove existing repeatable jobs to avoid duplicates on restart (the usual Bull pattern).
    // If the process stops between remove and add, the next start adds the jobs again.
    const repeatableJobs = await metaCapiEventQueue.getRepeatableJobs();
    for (const job of repeatableJobs) {
        await metaCapiEventQueue.removeRepeatableByKey(job.key);
    }

    await metaCapiEventQueue.add('send-meta-capi-events', {}, { repeat: META_CAPI_EVENT_REPEAT });

    await metaCapiEventQueue.add('purge-meta-capi-events', {}, { repeat: META_CAPI_PURGE_REPEAT });

    logger.info('Meta CAPI event sender cron job scheduled (every 5 minutes); outbox purge daily.');
};

metaCapiEventQueue.on('failed', (job: Bull.Job | undefined, err: Error) => {
    logger.error(`Meta CAPI event sender job ${job?.id} failed:`, err);
});

export default metaCapiEventQueue;
