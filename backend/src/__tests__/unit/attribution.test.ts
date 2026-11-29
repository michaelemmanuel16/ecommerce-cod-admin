import { describe, it, expect } from '@jest/globals';
import { buildAttribution, cleanFbc, cleanFbp, clampTracking } from '../../utils/attribution';

const now = new Date('2026-11-28T12:00:00Z');
const build = (input: Parameters<typeof buildAttribution>[0], hasPhone = false) => buildAttribution(input, { now, hasPhone });

describe('buildAttribution input checks (COD-227)', () => {
  it('keeps an fbc and fbp of the right shape', () => {
    const r = build({ fbc: 'fb.1.1700000000000.AbC-d_9', fbp: 'fb.1.1700000000000.1234567890' });
    expect(r.fbc).toBe('fb.1.1700000000000.AbC-d_9');
    expect(r.fbp).toBe('fb.1.1700000000000.1234567890');
    expect(r.attributionQuality).toBe('full');
  });

  it.each(['abc', 'fb.1.2.', 'fb.11.2.abc', 'fb.1.x.abc', 'fb.1.2.a b', 'fb.1.2.<script>', 'fb.1.2.a..b'])('drops an fbc of the wrong shape: %s', (v) => {
    expect(cleanFbc(v)).toBeNull();
    expect(build({ fbc: v }).fbc).toBeNull();
  });

  it.each(['abc', 'fb.1.2', 'fb.1.2.abc', 'fb.12.2.3', 'fb.1.x.3', 'fb.1.2.3.'])('drops an fbp of the wrong shape: %s', (v) => {
    expect(cleanFbp(v)).toBeNull();
    expect(build({ fbp: v }).fbp).toBeNull();
  });

  it('keeps an fbc and fbp with the Parameter Builder end part', () => {
    expect(cleanFbc('fb.1.1700000000000.IwAR0abc.AQ')).toBe('fb.1.1700000000000.IwAR0abc.AQ');
    expect(cleanFbp('fb.1.1700000000000.1234567890.Bg')).toBe('fb.1.1700000000000.1234567890.Bg');
  });

  it('drops an fbc or fbp longer than 500 chars', () => {
    expect(cleanFbc(`fb.1.2.${'a'.repeat(493)}`)).toBe(`fb.1.2.${'a'.repeat(493)}`);
    expect(cleanFbc(`fb.1.2.${'a'.repeat(494)}`)).toBeNull();
    expect(cleanFbp(`fb.1.2.${'1'.repeat(493)}`)).not.toBeNull();
    expect(cleanFbp(`fb.1.2.${'1'.repeat(494)}`)).toBeNull();
  });

  it('a dropped fbc counts as missing: quality falls back, and fbclid still builds one', () => {
    expect(build({ fbc: 'junk' }, true).attributionQuality).toBe('phone_only');
    expect(build({ fbc: 'junk' }, false).attributionQuality).toBe('none');
    expect(build({ fbc: 'junk', fbclid: 'IwAR123' }).fbc).toBe(`fb.1.${now.getTime()}.IwAR123`);
  });

  it('builds fbc from fbclid, and drops it when the fbclid has odd characters', () => {
    expect(build({ fbclid: 'IwAR-1_x' }).fbc).toBe(`fb.1.${now.getTime()}.IwAR-1_x`);
    expect(build({ fbclid: 'a b<c>' }).fbc).toBeNull();
  });

  it('keeps Meta ids that are digits only and stores null otherwise', () => {
    const ok = build({ utmCampaign: '120200000000001', utmTerm: '120200000000002', utmContent: '120200000000003' });
    expect([ok.metaCampaignId, ok.metaAdsetId, ok.metaAdId]).toEqual(['120200000000001', '120200000000002', '120200000000003']);
    const bad = build({ utmCampaign: '1202abc0001', utmTerm: '12 345678', utmContent: '12345' });
    expect([bad.metaCampaignId, bad.metaAdsetId, bad.metaAdId]).toEqual([null, null, null]);
    // the raw utm text is still kept
    expect(bad.utmCampaign).toBe('1202abc0001');
  });

  it('trims utm values and caps them at 255 chars', () => {
    const r = build({ utmSource: '  facebook  ', utmMedium: 'm'.repeat(300), utmCampaign: 'c'.repeat(256), utmTerm: '   ', utmContent: 'x'.repeat(255) });
    expect(r.utmSource).toBe('facebook');
    expect(r.utmMedium).toHaveLength(255);
    expect(r.utmCampaign).toHaveLength(255);
    expect(r.utmTerm).toBeNull();
    expect(r.utmContent).toHaveLength(255);
  });

  it('keeps the existing rules: ip must parse, url must be http(s)', () => {
    expect(build({ clientIp: '203.0.113.9' }).clientIp).toBe('203.0.113.9');
    expect(build({ clientIp: 'not-an-ip' }).clientIp).toBeNull();
    expect(build({ eventSourceUrl: 'https://shop.example/p?x=1' }).eventSourceUrl).toBe('https://shop.example/p?x=1');
    expect(build({ eventSourceUrl: 'javascript:alert(1)' }).eventSourceUrl).toBeNull();
    expect(clampTracking(5)).toBeNull();
  });
});
