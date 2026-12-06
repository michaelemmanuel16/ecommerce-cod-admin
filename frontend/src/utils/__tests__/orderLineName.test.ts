import { describe, it, expect } from 'vitest';
import { orderLineName } from '../orderLineName';

describe('orderLineName', () => {
  it('shows the Source product name for a line made from a Source product', () => {
    expect(orderLineName({ metadata: { upsellName: 'Buy one more!', upsellSource: 'product' }, product: { name: 'Tea 100g' } })).toBe('Tea 100g');
  });
  it('shows the Headline for a Manual entry line', () => {
    expect(orderLineName({ metadata: { upsellName: 'Free gift', upsellSource: 'manual' }, product: { name: 'Main product' } })).toBe('Free gift');
  });
  it('shows the Headline on old orders with no upsellSource', () => {
    expect(orderLineName({ metadata: { upsellName: 'Old add-on' }, product: { name: 'Main product' } })).toBe('Old add-on');
  });
  it('falls back to the product name, then Unknown product', () => {
    expect(orderLineName({ metadata: null, product: { name: 'Main product' } })).toBe('Main product');
    expect(orderLineName({ metadata: null, product: null })).toBe('Unknown product');
  });
});
