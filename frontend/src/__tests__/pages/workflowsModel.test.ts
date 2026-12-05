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
