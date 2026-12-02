import { describe, it, expect, vi } from 'vitest';

const get = vi.fn();
const post = vi.fn();
vi.mock('../../services/api', () => ({ default: { get: (...a: unknown[]) => get(...a), post: (...a: unknown[]) => post(...a) } }));

import { deliveriesService } from '../../services/deliveries.service';

describe('deliveries service', () => {
  it('reads one delivery fresh (skipCache), so the screen after complete or fail is never stale', async () => {
    get.mockResolvedValue({ data: { delivery: { id: 1 } } });
    await deliveriesService.getDeliveryByOrderId(5);
    await deliveriesService.getDeliveryById(5);
    expect(get).toHaveBeenNthCalledWith(1, '/api/deliveries/by-order/5', { skipCache: true });
    expect(get).toHaveBeenNthCalledWith(2, '/api/deliveries/5', { skipCache: true });
  });

  it('sends the upload kind before the file, so the folder is known', async () => {
    post.mockResolvedValue({ data: { imageUrl: 'x' } });
    await deliveriesService.uploadImage(new File(['a'], 'slip.png'), 'deposits');
    const body = post.mock.calls[0][1] as FormData;
    expect([...body.keys()]).toEqual(['kind', 'image']);
    expect(body.get('kind')).toBe('deposits');
    await deliveriesService.uploadImage(new File(['a'], 'p.png'));
    expect([...(post.mock.calls[1][1] as FormData).keys()]).toEqual(['image']);
  });
});
