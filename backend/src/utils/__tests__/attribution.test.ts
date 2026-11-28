import { buildAttribution, clampTracking } from '../attribution';

const now = new Date('2026-11-28T10:00:00.000Z');
const build = (input: Parameters<typeof buildAttribution>[0], hasPhone = true) =>
  buildAttribution(input, { now, hasPhone });

describe('clampTracking', () => {
  it('trims, caps at 255 and drops empty or non-string values', () => {
    expect(clampTracking('  abc  ')).toBe('abc');
    expect(clampTracking('x'.repeat(400))).toHaveLength(255);
    expect(clampTracking('   ')).toBeNull();
    expect(clampTracking(42)).toBeNull();
    expect(clampTracking(undefined)).toBeNull();
  });
});

describe('buildAttribution', () => {
  it('trims and clamps every string', () => {
    const r = build({ fbp: '  fb.1.1.2 ', utmSource: ' meta ', utmMedium: 'm'.repeat(400), clientUserAgent: 'u'.repeat(300) });
    expect(r.fbp).toBe('fb.1.1.2');
    expect(r.utmSource).toBe('meta');
    expect(r.utmMedium).toHaveLength(255);
    expect(r.clientUserAgent).toHaveLength(255);
  });

  it('turns empty and missing values into null', () => {
    const r = build({ utmSource: '  ', fbp: null }, false);
    expect(r).toMatchObject({ utmSource: null, fbp: null, fbc: null, clientIp: null, eventSourceUrl: null, metaAdId: null });
  });

  it('builds fbc from fbclid when fbc is missing', () => {
    expect(build({ fbclid: 'AbC123' }).fbc).toBe(`fb.1.${now.getTime()}.AbC123`);
  });

  it('keeps a given fbc and ignores fbclid', () => {
    expect(build({ fbc: 'fb.1.111.keep', fbclid: 'other' }).fbc).toBe('fb.1.111.keep');
  });

  it('has no fbc without fbclid or fbc', () => {
    expect(build({}).fbc).toBeNull();
  });

  it('keeps a valid IPv4 and IPv6 and drops other text', () => {
    expect(build({ clientIp: '41.66.1.2' }).clientIp).toBe('41.66.1.2');
    expect(build({ clientIp: '2a00:1450::1' }).clientIp).toBe('2a00:1450::1');
    expect(build({ clientIp: 'not-an-ip' }).clientIp).toBeNull();
    expect(build({ clientIp: '41.66.1.2, 10.0.0.1' }).clientIp).toBeNull();
  });

  it('keeps eventSourceUrl only for an http(s) URL', () => {
    expect(build({ eventSourceUrl: 'https://shop.example.com/p?x=1' }).eventSourceUrl).toBe('https://shop.example.com/p?x=1');
    expect(build({ eventSourceUrl: 'http://shop.example.com' }).eventSourceUrl).toBe('http://shop.example.com');
    expect(build({ eventSourceUrl: 'javascript:alert(1)' }).eventSourceUrl).toBeNull();
    expect(build({ eventSourceUrl: 'ftp://x.com/a' }).eventSourceUrl).toBeNull();
    expect(build({ eventSourceUrl: 'not a url' }).eventSourceUrl).toBeNull();
  });

  it('sets the Meta ids from utm values only when all digits, 6 to 20 long', () => {
    const ok = build({ utmCampaign: '120247881731110375', utmTerm: '123456', utmContent: '12345678901234567890' });
    expect(ok).toMatchObject({ metaCampaignId: '120247881731110375', metaAdsetId: '123456', metaAdId: '12345678901234567890' });
    const bad = build({ utmCampaign: '12345', utmTerm: '123456789012345678901', utmContent: 'ad_12345678' });
    expect(bad).toMatchObject({ metaCampaignId: null, metaAdsetId: null, metaAdId: null });
    expect(bad.utmCampaign).toBe('12345');
    expect(build({ utmCampaign: '12345a67' }).metaCampaignId).toBeNull();
  });

  it('is full with fbc or fbp, phone_only with a phone only, none otherwise', () => {
    expect(build({ fbc: 'fb.1.1.a' }, false).attributionQuality).toBe('full');
    expect(build({ fbp: 'fb.1.1.2' }, false).attributionQuality).toBe('full');
    expect(build({ fbclid: 'x' }, false).attributionQuality).toBe('full');
    expect(build({}, true).attributionQuality).toBe('phone_only');
    expect(build({ utmSource: 'meta' }, false).attributionQuality).toBe('none');
  });
});
