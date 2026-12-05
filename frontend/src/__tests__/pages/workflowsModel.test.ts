import { describe, it, expect } from 'vitest';
import { balanceWeights, equalShares, formFromWorkflow, normaliseWeights, toBody } from '../../pages/workflows/model';
import { workflow } from '../fixtures/workflows';

const wa = (config: Record<string, unknown>) => workflow({ actions: [{ type: 'send_whatsapp', config }] });
const roundTrip = (config: Record<string, unknown>) => toBody(formFromWorkflow(wa(config))).actions[0];

describe('send_whatsapp action round-trip', () => {
  it('keeps customLink on load and save', () => {
    const link = 'https://drive.google.com/file/d/abc';
    expect(formFromWorkflow(wa({ templateKey: 'delivered', customLink: link })).actions[0].config.customLink).toBe(link);
    expect(roundTrip({ templateKey: 'delivered', customLink: link })).toEqual({ type: 'send_whatsapp', config: { templateKey: 'delivered', customLink: link } });
  });

  it('leaves customLink out when absent or blank', () => {
    expect(roundTrip({ templateKey: 'delivered' }).config).toEqual({ templateKey: 'delivered' });
    expect(roundTrip({ templateKey: 'delivered', customLink: '   ' }).config).toEqual({ templateKey: 'delivered' });
  });
});

describe('old assign_user action', () => {
  const old = (config: Record<string, unknown>) => workflow({ actions: [{ type: 'assign_user', config: { userType: 'delivery_agent', ...config } }] });
  const load = (config: Record<string, unknown>) => formFromWorkflow(old(config)).actions[0];
  const save = (config: Record<string, unknown>) => toBody(formFromWorkflow(old(config))).actions[0];

  it('keeps the person on load and save (onlyUnassigned, even)', () => {
    const cfg = { assignments: [{ userId: 5, weight: 100 }], onlyUnassigned: true, distributionMode: 'even' };
    expect(load(cfg)).toMatchObject({ type: 'assign_to', config: { role: 'delivery_agent', userIds: [5], split: 'even' } });
    expect(save(cfg)).toEqual({ type: 'assign_to', config: { role: 'delivery_agent', userIds: [5], split: 'even' } });
  });

  it('keeps people, weights and split (applyToAllUnassigned false, weighted)', () => {
    const cfg = { assignments: [{ userId: 5, weight: 70 }, { userId: 6, weight: 30 }], applyToAllUnassigned: false, distributionMode: 'weighted' };
    expect(save(cfg)).toEqual({ type: 'assign_to', config: { role: 'delivery_agent', userIds: [5, 6], split: 'weighted', weights: { 5: 70, 6: 30 } } });
  });

  it('keeps the role and shows an empty list as nobody picked', () => {
    const a = formFromWorkflow(workflow({ actions: [{ type: 'assign_user', config: { userType: 'sales_rep', assignments: [], onlyUnassigned: true, distributionMode: 'even' } }] })).actions[0];
    expect(a.config).toMatchObject({ role: 'sales_rep', userIds: [], split: 'even' });
  });

  it('treats an unknown mode as even and ignores bad or repeated ids', () => {
    expect(save({ assignments: [{ userId: 5 }, { userId: 5 }, { userId: 'x' }], distributionMode: 'random' }).config).toEqual({ role: 'delivery_agent', userIds: [5], split: 'even' });
  });
});

describe('weighted split as percentages', () => {
  const sum = (w: Record<string, number>) => Object.values(w).reduce((a, b) => a + b, 0);

  it('two people: the other gets 100 minus the changed one', () => {
    expect(balanceWeights([5, 6], { 5: 50, 6: 50 }, 5, 80)).toEqual({ 5: 80, 6: 20 });
    expect(balanceWeights([5, 6], { 5: 80, 6: 20 }, 6, 100)).toEqual({ 5: 0, 6: 100 });
  });

  it('three or more: the others share what is left in their current ratio', () => {
    expect(balanceWeights([1, 2, 3], { 1: 50, 2: 30, 3: 20 }, 1, 20)).toEqual({ 1: 20, 2: 48, 3: 32 });
  });

  it('shares equally when all the others are 0', () => {
    expect(balanceWeights([1, 2, 3], { 1: 100, 2: 0, 3: 0 }, 1, 60)).toEqual({ 1: 60, 2: 20, 3: 20 });
  });

  it('always adds up to 100 and clamps to 0..100', () => {
    for (const x of [0, 7, 33, 61, 99, 100]) expect(sum(balanceWeights([1, 2, 3, 4], { 1: 25, 2: 25, 3: 25, 4: 25 }, 2, x))).toBe(100);
    expect(balanceWeights([5, 6], { 5: 50, 6: 50 }, 5, 250)).toEqual({ 5: 100, 6: 0 });
    expect(balanceWeights([5, 6], { 5: 50, 6: 50 }, 5, -4)).toEqual({ 5: 0, 6: 100 });
  });

  it('equal shares: the first person takes the remainder', () => {
    expect(equalShares([1, 2, 3])).toEqual({ 1: 34, 2: 33, 3: 33 });
    expect(equalShares([1, 2])).toEqual({ 1: 50, 2: 50 });
    expect(equalShares([1])).toEqual({ 1: 100 });
  });

  it('loads old weights as percentages in the same ratio', () => {
    expect(normaliseWeights([5], { 5: 100 })).toEqual({ 5: 100 });
    expect(normaliseWeights([5, 6], { 5: 3, 6: 1 })).toEqual({ 5: 75, 6: 25 });
    expect(sum(normaliseWeights([1, 2, 3, 4, 5, 6, 7, 8], Object.fromEntries([1, 2, 3, 4, 5, 6, 7, 8].map((i) => [i, 12.5]))))).toBe(100);
    expect(normaliseWeights([1, 2], { 1: 0, 2: 0 })).toEqual({ 1: 50, 2: 50 });
  });

  it('an old workflow loads normalised and saves percentages', () => {
    const w = workflow({ actions: [{ type: 'assign_user', config: { userType: 'delivery_agent', assignments: [{ userId: 5, weight: 300 }, { userId: 6, weight: 100 }], distributionMode: 'weighted' } }] });
    expect(toBody(formFromWorkflow(w)).actions[0].config).toEqual({ role: 'delivery_agent', userIds: [5, 6], split: 'weighted', weights: { 5: 75, 6: 25 } });
  });
});
