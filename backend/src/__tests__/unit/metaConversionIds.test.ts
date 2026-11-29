import { describe, it, expect } from '@jest/globals';
import { parseConversionId } from '../../services/metaAdsConnectionService';

describe('parseConversionId (COD-203)', () => {
  it('accepts 6 to 20 digits and trims', () => {
    expect(parseConversionId('123456')).toBe('123456');
    expect(parseConversionId(' 12345678901234567890 ')).toBe('12345678901234567890');
  });
  it('clears on null, undefined or empty', () => {
    expect(parseConversionId(null)).toBeNull();
    expect(parseConversionId(undefined)).toBeNull();
    expect(parseConversionId('  ')).toBeNull();
  });
  it('rejects letters, short, long and non-strings', () => {
    for (const v of ['12ab56', '12345', '123456789012345678901', '12 34 56', 123456, {}]) expect(parseConversionId(v)).toBeUndefined();
  });
});
