import { describe, expect, it } from 'vitest';
import { formatPhoneLocal } from '../../utils/format';
import { normalizePhone, phonePlaceholder } from '../../utils/phone';
import { useConfigStore } from '../../stores/configStore';

describe('formatPhoneLocal', () => {
  // the test setup gives every test a Ghana store; the "no country known" cases clear it
  const noCountry = () => useConfigStore.setState({ country: '', countryCode: '' });
  it('shows a number of the store country in local format, any country', () => {
    expect(formatPhoneLocal('+233245550103', 'GH')).toBe('024 555 0103');
    expect(formatPhoneLocal('+2348031234567', 'NG')).toBe('0803 123 4567');
    expect(formatPhoneLocal('+254712345678', 'KE')).toBe('0712 345678');
    expect(formatPhoneLocal('+5511912345678', 'BR')).toBe('(11) 91234-5678');
  });

  it('shows a number of another country in full, and every number in full when no country is known', () => {
    expect(formatPhoneLocal('+233245550103')).toBe('024 555 0103'); // a Ghana store
    noCountry();
    expect(formatPhoneLocal('+233245550103', 'KE')).toBe('+233245550103');
    expect(formatPhoneLocal('+233245550103')).toBe('+233245550103');
  });

  it('normalizes a local number in the given country: Kenya and Brazil need no code of their own', () => {
    expect(normalizePhone('0712 345 678', 'KE')).toBe('+254712345678');
    expect(normalizePhone('(11) 91234-5678', 'BR')).toBe('+5511912345678');
    expect(normalizePhone('0245550103', 'GH')).toBe('+233245550103');
    noCountry();
    expect(normalizePhone('0712345678')).toBeNull(); // no store country known: only international numbers parse
  });

  it('gives a neutral example for the placeholder', () => {
    noCountry();
    expect(phonePlaceholder()).toBe('+XXX XX XXX XXXX');
    expect(phonePlaceholder('KE')).toMatch(/^07\d{2} \d{6}$/);
  });

  it('leaves other values as stored', () => {
    expect(formatPhoneLocal('0245550103')).toBe('0245550103');
  });
});
