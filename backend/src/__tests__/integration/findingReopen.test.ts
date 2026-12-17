/**
 * A closed Finding must not come back (findingService.openFindingOnce `reopenOnChange` and syncFindings).
 * Rules: none -> open one; open -> update; closed with the same amount -> nothing; closed with a new amount -> a new
 * open Finding whose note says what the amount was when it closed. Throwaway tenant on the test DB.
 */
import { describe, it, expect, beforeAll, afterAll } from '@jest/globals';
import '../mocks/logger.mock';
import { prismaBase } from '../../utils/prisma';
import { runInTenant } from '../../utils/tenantContext';
import { createTenant, deleteTenantRows } from './helpers/twoTenants';
import { openFindingOnce, syncFindings } from '../../services/findingService';

jest.setTimeout(120_000);

let tenantId: string;
const key = (subjectId: string) => ({ type: 'ledger_gap' as const, subjectType: 'day', subjectId });
const rows = (subjectId: string) => prismaBase.finding.findMany({ where: { tenantId, ...key(subjectId) }, orderBy: { id: 'asc' } });
const one = (subjectId: string, amount: number | null, note = 'gap') =>
  runInTenant(tenantId, () => openFindingOnce({ tenantId, ...key(subjectId), amount, note }, { updateAmount: true, reopenOnChange: true }));
const close = (id: number, status: 'explained' | 'written_off' | 'closed', resolvedAt = new Date('2026-11-14T10:00:00Z')) =>
  prismaBase.finding.update({ where: { id }, data: { status, resolvedAt, explanation: 'x' } });

beforeAll(async () => { tenantId = (await createTenant('Finding Reopen')).id; });
afterAll(async () => { await deleteTenantRows([tenantId]); await prismaBase.$disconnect(); });

describe('openFindingOnce with reopenOnChange', () => {
  it('rule 2: no Finding -> creates an open one', async () => {
    await one('d1', 100);
    const r = await rows('d1');
    expect(r).toHaveLength(1);
    expect([r[0].status, Number(r[0].amount), r[0].note]).toEqual(['open', 100, 'gap']);
  });

  it('rule 3: latest is open -> same row, the amount is updated', async () => {
    await one('d1', 120);
    const r = await rows('d1');
    expect(r).toHaveLength(1);
    expect(Number(r[0].amount)).toBe(120);
  });

  it.each(['explained', 'written_off', 'closed'] as const)('rule 4: latest is %s with the same amount -> nothing', async (status) => {
    const id = `same-${status}`;
    await one(id, 50);
    await close((await rows(id))[0].id, status);
    await one(id, 50);
    await one(id, 50);
    const r = await rows(id);
    expect(r).toHaveLength(1);
    expect(r[0].status).toBe(status);
  });

  it('rule 4: null equals null', async () => {
    await one('null', null);
    await close((await rows('null'))[0].id, 'explained');
    await one('null', null);
    expect(await rows('null')).toHaveLength(1);
  });

  it('rule 5: latest is closed with a different amount -> a new open Finding that says what it was when closed', async () => {
    await one('d5', 80.5, 'orders up');
    await close((await rows('d5'))[0].id, 'explained', new Date('2026-11-08T09:00:00Z'));
    await one('d5', 95, 'orders up');
    const r = await rows('d5');
    expect(r.map((f) => f.status)).toEqual(['explained', 'open']);
    expect(Number(r[1].amount)).toBe(95);
    expect(r[1].note).toBe('orders up Was 80.50 when closed on 8 Nov.');
    // The new one is now the latest: a run with the same amount changes nothing
    await one('d5', 95, 'orders up');
    expect(await rows('d5')).toHaveLength(2);
  });

  it('latest wins: an older closed Finding with another amount does not matter', async () => {
    await one('d6', 10);
    await close((await rows('d6'))[0].id, 'explained');
    await one('d6', 20); // new open Finding
    await close((await rows('d6'))[1].id, 'written_off');
    await one('d6', 20);
    expect(await rows('d6')).toHaveLength(2);
  });

  it('systemClosedIsNew: a Finding the system closed does not stop the same amount; an owner decision still does', async () => {
    const sys = (id: string) => runInTenant(tenantId, () => openFindingOnce({ tenantId, ...key(id), amount: 7 }, { reopenOnChange: true, systemClosedIsNew: true }));
    await sys('s1');
    await close((await rows('s1'))[0].id, 'closed');
    await sys('s1');
    expect((await rows('s1')).map((f) => f.status)).toEqual(['closed', 'open']);
    await sys('s2');
    await close((await rows('s2'))[0].id, 'explained');
    await sys('s2');
    expect(await rows('s2')).toHaveLength(1);
  });
});

describe('syncFindings (many keys)', () => {
  const item = (subjectId: string, amount: number, note = 'n') => ({ tenantId, ...key(subjectId), amount, note });
  const sync = (items: ReturnType<typeof item>[], updateOpen = true) => runInTenant(tenantId, () => syncFindings(items, { updateOpen }));

  it('creates missing, updates open ones, leaves closed ones with the same amount, reopens changed ones', async () => {
    expect(await sync([item('b1', 1), item('b2', 2), item('b3', 3), item('b4', 4)])).toBe(4);
    for (const id of ['b3', 'b4']) await close((await rows(id))[0].id, 'explained', new Date('2026-12-02T10:00:00Z'));

    const created = await sync([item('b1', 10, 'new note'), item('b2', 2), item('b3', 3), item('b4', 40, 'changed')]);
    expect(created).toBe(1);
    expect(Number((await rows('b1'))[0].amount)).toBe(10);
    expect((await rows('b1'))[0].note).toBe('new note');
    expect(await rows('b2')).toHaveLength(1);
    expect((await rows('b3')).map((f) => f.status)).toEqual(['explained']);
    const b4 = await rows('b4');
    expect(b4.map((f) => f.status)).toEqual(['explained', 'open']);
    expect(b4[1].note).toBe('changed Was 4.00 when closed on 2 Dec.');

    // Second identical run: nothing created
    expect(await sync([item('b1', 10, 'new note'), item('b3', 3), item('b4', 40, 'changed')])).toBe(0);
  });

  it('updateOpen false leaves an open Finding alone', async () => {
    await sync([item('b5', 5)]);
    await sync([item('b5', 6)], false);
    expect(Number((await rows('b5'))[0].amount)).toBe(5);
  });
});
