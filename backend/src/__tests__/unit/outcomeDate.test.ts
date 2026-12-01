/** Pre-launch A3: outcomeIn picks the outcome column per status and refuses a status with no outcome day. */
import { describe, it, expect } from '@jest/globals';
import { outcomeIn } from '../../utils/outcomeDate';

const range = { gte: new Date('2026-12-01T00:00:00.000Z'), lt: new Date('2026-12-02T00:00:00.000Z') };

describe('outcomeIn', () => {
  it('delivered uses deliveryDate, returned uses returnedAt, failed_delivery uses updatedAt', () => {
    expect(outcomeIn('delivered', range)).toEqual({ status: 'delivered', deliveryDate: range });
    expect(outcomeIn('returned', range)).toEqual({ status: 'returned', returnedAt: range });
    expect(outcomeIn('failed_delivery', range)).toEqual({ status: 'failed_delivery', updatedAt: range });
  });

  it('throws for a status with no outcome day instead of filtering on updatedAt', () => {
    expect(() => outcomeIn('pending_confirmation' as never, range)).toThrow('No outcome date');
  });
});
