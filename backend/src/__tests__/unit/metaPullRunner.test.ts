import { describe, it, expect, beforeEach, jest } from '@jest/globals';
import '../mocks/logger.mock';

// M8b-T09: the ad pull runs after the campaign pull and can never block or undo it.
const mockPullAccount = jest.fn<(...a: any[]) => Promise<string[]>>();
const mockPullAds = jest.fn<(...a: any[]) => Promise<void>>();
const mockPostSpend = jest.fn<(...a: any[]) => Promise<any>>();
jest.mock('../../services/marketing/metaInsightsService', () => ({
  pullAccount: (...a: any[]) => mockPullAccount(...a),
  pullAccountAds: (...a: any[]) => mockPullAds(...a),
}));
jest.mock('../../services/marketing/metaLedgerService', () => ({
  postMetaSpend: (...a: any[]) => mockPostSpend(...a),
}));

import { runAccountPull } from '../../services/marketing/metaPullRunner';

beforeEach(() => jest.clearAllMocks());

describe('runAccountPull', () => {
  it('pulls ads for the pulled dates after the campaign pull', async () => {
    mockPullAccount.mockResolvedValue(['2026-11-09', '2026-11-10', '2026-11-11']);
    expect(await runAccountPull(7)).toHaveLength(3);
    expect(mockPullAds).toHaveBeenCalledWith(7, ['2026-11-09', '2026-11-10', '2026-11-11']);
    expect(mockPostSpend).toHaveBeenCalledTimes(1);
  });

  it('skips the ad pull when the campaign pull was skipped or failed', async () => {
    mockPullAccount.mockResolvedValue([]);
    expect(await runAccountPull(7)).toEqual([]);
    expect(mockPullAds).not.toHaveBeenCalled();
  });

  it('a ledger failure does not stop the ad pull', async () => {
    mockPullAccount.mockResolvedValue(['2026-11-11']);
    mockPostSpend.mockRejectedValue(new Error('ledger down'));
    expect(await runAccountPull(7)).toEqual(['2026-11-11']);
    expect(mockPullAds).toHaveBeenCalled();
  });
});
