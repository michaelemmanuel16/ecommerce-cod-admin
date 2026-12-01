/** Pre-launch A3: applying a partner status file moves orders to delivered, failed_delivery and returned, so it drops the analytics cache. */
import { describe, it, expect, jest, beforeEach } from '@jest/globals';

const clearCache = jest.fn();
const applyPartnerCsv = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.mock('../../middleware/cache', () => ({ clearCache: (...a: unknown[]) => clearCache(...a) }));
jest.mock('../../services/partnerCsvService', () => ({
  applyPartnerCsv: (...a: unknown[]) => applyPartnerCsv(...a),
  previewPartnerCsv: jest.fn(),
}));

import { csvApply } from '../../controllers/deliveryPartnerController';

describe('csvApply', () => {
  beforeEach(() => jest.clearAllMocks());

  it('clears the analytics cache after the file is applied, and returns the result', async () => {
    applyPartnerCsv.mockResolvedValue({ applied: 2 });
    const res = { json: jest.fn() };
    await csvApply({ user: { id: 1, role: 'admin' }, params: { id: '5' }, body: { csv: 'x', fileHash: 'h' } } as never, res as never);
    expect(clearCache).toHaveBeenCalledWith('/api/analytics');
    expect(res.json).toHaveBeenCalledWith({ applied: 2 });
  });

  it('does not clear the cache when the apply fails', async () => {
    applyPartnerCsv.mockRejectedValue(new Error('stale file'));
    const res = { json: jest.fn() };
    await expect(csvApply({ user: { id: 1, role: 'admin' }, params: { id: '5' }, body: {} } as never, res as never)).rejects.toThrow('stale file');
    expect(clearCache).not.toHaveBeenCalled();
  });
});
