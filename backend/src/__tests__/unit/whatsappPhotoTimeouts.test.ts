/** A photo takes longer than a text: what a Meta time limit says, and the longer limit of the reply route. */
import { describe, it, expect, beforeEach, afterEach, jest } from '@jest/globals';
import { prismaMock } from '../mocks/prisma.mock';
import '../mocks/logger.mock';
import { whatsappCloudProvider, clearWhatsAppConfigCache } from '../../services/messaging/providers/whatsappCloudProvider';
import { requestTimeout } from '../../middleware/requestTimeout';

const realFetch = global.fetch;
const photo = { tenantId: 't1', to: '233', media: { buffer: Buffer.from('x'), mimeType: 'image/png', filename: 'a.png' } };
const timeout = () => Object.assign(new Error('aborted'), { name: 'TimeoutError' });

describe('photo send time limits', () => {
  const saved = { ...process.env };
  beforeEach(() => {
    clearWhatsAppConfigCache();
    (prismaMock.systemConfig.findFirst as any).mockResolvedValue(null);
    process.env.WHATSAPP_ACCESS_TOKEN = 'tok';
    process.env.WHATSAPP_PHONE_NUMBER_ID = 'pn';
  });
  afterEach(() => { process.env = { ...saved }; global.fetch = realFetch; });

  it('a slow upload says the photo was not sent', async () => {
    global.fetch = jest.fn<any>().mockRejectedValue(timeout()) as any;
    const r = await whatsappCloudProvider.send(photo);
    expect(r).toMatchObject({ accepted: false, error: expect.stringContaining('It was not sent') });
    expect(r.mediaId).toBeUndefined();
  });

  it('a slow send after the upload says it may have been sent, and keeps the id', async () => {
    global.fetch = jest.fn<any>().mockResolvedValueOnce(new Response('{"id":"9"}')).mockRejectedValue(timeout()) as any;
    expect(await whatsappCloudProvider.send(photo)).toMatchObject({ accepted: false, mediaId: '9', error: expect.stringContaining('may have been sent') });
  });
});

describe('requestTimeout on a route', () => {
  afterEach(() => { jest.useRealTimers(); });

  it('replaces the global limit', () => {
    jest.useFakeTimers();
    const res: any = { locals: {}, headersSent: false, on: jest.fn(), status: jest.fn(() => ({ json: jest.fn() })) };
    const req: any = { method: 'POST', path: '/x' };
    requestTimeout(30_000)(req, res, () => {});
    requestTimeout(90_000)(req, res, () => {});
    jest.advanceTimersByTime(60_000);
    expect(res.status).not.toHaveBeenCalled();
    jest.advanceTimersByTime(30_000);
    expect(res.status).toHaveBeenCalledWith(408);
  });
});
