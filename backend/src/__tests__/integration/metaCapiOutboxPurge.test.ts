/**
 * COD-226: the daily purge of old final meta_capi_events rows. Real DB, two tenants.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import { prismaBase } from '../../utils/prisma';
import { purgeOldCapiEvents, CAPI_OUTBOX_RETENTION_DAYS } from '../../services/metaCapiEventSender';
import { createTwoTenants, TwoTenants } from './helpers/twoTenants';
import { runInTenant } from '../../utils/tenantContext';

let pair: TwoTenants;
const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-11-28T12:00:00Z');
const old = new Date(now.getTime() - (CAPI_OUTBOX_RETENTION_DAYS + 1) * DAY);
const recent = new Date(now.getTime() - (CAPI_OUTBOX_RETENTION_DAYS - 1) * DAY);
let seq = 0;

const mk = (tenantId: string, orderId: number, status: any, updatedAt: Date) =>
  prismaBase.metaCapiEvent.create({
    data: { tenantId, orderId, eventName: 'OrderConfirmed', eventId: `purge-${Date.now()}-${seq++}`, eventTime: updatedAt, status, createdAt: updatedAt, updatedAt },
  }).then((r) => r.id);

beforeAll(async () => { pair = await createTwoTenants('capipurge'); }, 30000);
afterAll(async () => { await pair.cleanup(); await prismaBase.$disconnect(); });

describe('purgeOldCapiEvents', () => {
  it('deletes old final rows only: new final rows, old pending rows and other tenants rows stay', async () => {
    const { a, b } = pair;
    const oldFinal = [
      await mk(a.id, a.ids.order, 'sent', old),
      await mk(a.id, a.ids.order, 'failed', old),
      await mk(a.id, a.ids.order, 'skipped_too_old', old),
      await mk(a.id, a.ids.order, 'skipped_no_config', old),
      await mk(a.id, a.ids.order, 'skipped_deleted', old),
    ];
    const newFinal = await mk(a.id, a.ids.order, 'sent', recent);
    const oldPending = await mk(a.id, a.ids.order, 'pending', old);
    const otherTenantOld = await mk(b.id, b.ids.order, 'sent', old);

    const count = await runInTenant(a.id, () => purgeOldCapiEvents(a.id, now));

    expect(count).toBe(oldFinal.length);
    expect(await prismaBase.metaCapiEvent.count({ where: { id: { in: oldFinal } } })).toBe(0);
    expect(await prismaBase.metaCapiEvent.count({ where: { id: { in: [newFinal, oldPending, otherTenantOld] } } })).toBe(3);
  });
});
