import { describe, it, expect } from 'vitest';
import { formFromWorkflow, toBody } from '../../pages/workflows/model';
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
