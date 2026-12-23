/** The album mark: 90 seconds, per store and sender, in this process when Redis is not ready and in Redis when it is. */
import { describe, it, expect, jest, afterEach } from '@jest/globals';
import '../mocks/logger.mock';

const mockRedis: any = { status: 'end' };
jest.mock('../../middleware/cache.middleware', () => ({ redis: mockRedis }));

import { ALBUM_TTL_MS, clearAlbum, getAlbum, setAlbum } from '../../services/messaging/albumMark';

describe('album mark', () => {
  afterEach(() => { mockRedis.status = 'end'; });

  it('lasts 90 seconds, a refresh starts them again, and it can be ended', async () => {
    let now = 1_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    await setAlbum('t1', '233000000000', 'a1');
    expect(await getAlbum('t1', '233000000000')).toBe('a1');
    expect(await getAlbum('t2', '233000000000')).toBeNull();
    now += ALBUM_TTL_MS - 1;
    await setAlbum('t1', '233000000000', 'a1');
    now += ALBUM_TTL_MS - 1;
    expect(await getAlbum('t1', '233000000000')).toBe('a1');
    now += 1;
    expect(await getAlbum('t1', '233000000000')).toBeNull();

    await setAlbum('t1', '233000000000', 'a2');
    await clearAlbum('t1', '233000000000');
    expect(await getAlbum('t1', '233000000000')).toBeNull();
  });

  it('uses Redis with an expiry when it is ready, and this process when a command fails', async () => {
    mockRedis.status = 'ready';
    mockRedis.set = jest.fn<any>().mockResolvedValue('OK');
    mockRedis.get = jest.fn<any>().mockResolvedValue('r1');
    mockRedis.del = jest.fn<any>().mockResolvedValue(1);
    await setAlbum('t1', '233000000001', 'r1');
    expect(mockRedis.set).toHaveBeenCalledWith('wa-album:t1:233000000001', 'r1', 'PX', 90_000);
    expect(await getAlbum('t1', '233000000001')).toBe('r1');

    mockRedis.set = jest.fn<any>().mockRejectedValue(new Error('down'));
    mockRedis.get = jest.fn<any>().mockRejectedValue(new Error('down'));
    await setAlbum('t1', '233000000001', 'm1');
    expect(await getAlbum('t1', '233000000001')).toBe('m1');
  });
});
