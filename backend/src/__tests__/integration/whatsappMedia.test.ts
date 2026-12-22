/** WhatsApp photos, stickers, reactions and live updates, on the real API. Meta is a stubbed `fetch`. */
import { jest, describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from '@jest/globals';
import request from 'supertest';
import app from '../../server';
import { prismaBase } from '../../utils/prisma';
import { runInTenant } from '../../utils/tenantContext';
import { createTenant, deleteTenantRows, mkUser } from './helpers/twoTenants';
import { bearer } from './helpers/superAdminToken';
import { getSocketInstance } from '../../utils/socketInstance';
import { processInboundWhatsapp } from '../../services/messaging/inbound';
import { messageStatus } from '../../services/messaging/messageStatus';
import { clearWhatsAppConfigCache } from '../../services/whatsappService';
import logger from '../../utils/logger';

jest.mock('../../utils/socketInstance', () => ({
  setSocketInstance: jest.fn(),
  getSocketInstance: jest.fn(),
  hasSocketInstance: jest.fn(),
}));

const SUFFIX = Date.now();
const PHONE = `+23324${String(SUFFIX).slice(-7)}`;
const FROM = PHONE.slice(1);
let tenantA: string;
let tenantB: string;
let owner: { id: number; token: string };
let rep: { id: number; token: string };
let otherRep: { id: number; token: string };
let ownerB: { id: number; token: string };
let convId: number;
let seq = 0;

/** Every socket emit: the rooms it was chained to, the event and the payload. */
let emits: Array<{ rooms: string[]; event: string; data: any }> = [];
const chain = (rooms: string[]): any => ({
  to: (room: string) => chain([...rooms, room]),
  emit: (event: string, data: any) => emits.push({ rooms, event, data }),
});
const updates = () => emits.filter((e) => e.event === 'conversation:updated');

const deliver = (message: Record<string, unknown>, at = Math.floor(Date.now() / 1000)) => {
  const id = `wamid.media.${SUFFIX}.${seq++}`;
  return runInTenant(tenantA, () => processInboundWhatsapp(tenantA, {
    body: { entry: [{ changes: [{ field: 'messages', value: { messages: [{ from: FROM, id, timestamp: String(at), ...message }] } }] }] },
  })).then(() => id);
};
const react = (target: string, emoji: string | undefined, at: number) =>
  deliver({ type: 'reaction', reaction: { message_id: target, ...(emoji ? { emoji } : {}) } }, at);

const rowOf = (providerMessageId: string) => prismaBase.messageLog.findUniqueOrThrow({ where: { providerMessageId } });
const mkMsg = (data: Record<string, unknown> = {}) => prismaBase.messageLog.create({
  data: {
    tenantId: tenantA, channel: 'whatsapp', direction: 'inbound', conversationId: convId, messageBody: '[image]', status: 'delivered',
    provider: 'whatsapp_cloud', providerMessageId: `seed-${SUFFIX}-${seq++}`, ...data,
  } as any,
});
const thread = async () => (await request(app).get(`/api/conversations/${convId}/messages`).set(bearer(owner.token)).expect(200)).body.messages as any[];
const reply = (token = owner.token) => request(app).post(`/api/conversations/${convId}/reply`).set(bearer(token));
const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
const attachJpeg = (r: request.Test, buffer: Buffer = jpeg, contentType = 'image/jpeg') => r.attach('image', buffer, { filename: 'a.jpg', contentType });

const realFetch = global.fetch;
let fetchMock: jest.Mock<any>;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
const file = (bytes: Buffer, type = 'image/jpeg', status = 200) => new Response(new Uint8Array(bytes), { status, headers: { 'Content-Type': type } });

beforeAll(async () => {
  tenantA = (await createTenant('WA Media A')).id;
  tenantB = (await createTenant('WA Media B')).id;
  owner = await mkUser(tenantA, 'owner', 'super_admin');
  rep = await mkUser(tenantA, 'rep', 'sales_rep');
  otherRep = await mkUser(tenantA, 'rep2', 'sales_rep');
  ownerB = await mkUser(tenantB, 'ownerb', 'super_admin');
  await prismaBase.systemConfig.create({
    data: {
      tenantId: tenantA, timeZone: 'Africa/Accra',
      whatsappProvider: { isEnabled: true, accessToken: 'tok-secret', phoneNumberId: 'pnid-media', appSecret: 's', webhookVerifyToken: 'v' } as any,
    },
  });
  convId = (await prismaBase.conversation.create({
    data: { tenantId: tenantA, channel: 'whatsapp', phone: PHONE, lastMessageAt: new Date(), lastInboundAt: new Date(), assignedToId: rep.id },
  })).id;
});

afterAll(async () => {
  clearWhatsAppConfigCache();
  await deleteTenantRows([tenantA, tenantB]);
  await prismaBase.$disconnect();
});

beforeEach(() => {
  clearWhatsAppConfigCache();
  emits = [];
  (getSocketInstance as jest.Mock).mockReturnValue(chain([]));
  fetchMock = jest.fn();
  global.fetch = fetchMock as any;
});
afterEach(() => {
  global.fetch = realFetch;
  delete process.env.WHATSAPP_CAPTURE_PHONE;
  delete process.env.WHATSAPP_MEDIA_HOSTS;
});

describe('inbound photos and stickers', () => {
  it('saves the media, shows the caption only, and notifies', async () => {
    await prismaBase.conversation.update({ where: { id: convId }, data: { unanswered: false, assignedToId: rep.id } });
    const id = await deliver({ type: 'image', image: { id: '111', mime_type: 'image/jpeg', caption: 'my receipt' } });
    const row = await rowOf(id);
    expect(row.messageBody).toBe('my receipt');
    expect((row.metadata as any).media).toEqual({ id: '111', kind: 'image', mimeType: 'image/jpeg' });
    expect((await prismaBase.conversation.findUniqueOrThrow({ where: { id: convId } })).unanswered).toBe(true);

    const bare = await deliver({ type: 'sticker', sticker: { id: '222', mime_type: 'image/webp', animated: true } });
    expect((await rowOf(bare)).messageBody).toBe('[sticker]');
    const notice = await prismaBase.notification.findFirst({ where: { tenantId: tenantA, userId: rep.id }, orderBy: { id: 'desc' } });
    expect(notice!.message).toContain('Sticker');

    const shown = (await thread()).find((m) => m.id === (row.id + 1));
    expect(shown).toMatchObject({ messageBody: '', media: { kind: 'sticker', available: true }, reaction: null });
    expect(JSON.stringify(await thread())).not.toContain('222');
    const list = await request(app).get(`/api/conversations/${convId}`).set(bearer(owner.token)).expect(200);
    expect(list.body.lastMessagePreview).toBe('Sticker');
  });

  it('a caption "yes" or "stop" changes no order and no opt-out', async () => {
    const customer = await prismaBase.customer.create({
      data: { firstName: 'Ama', lastName: 'Media', phoneNumber: PHONE, address: '1', state: 'Greater Accra', area: 'Accra', tenantId: tenantA },
    });
    const order = await prismaBase.order.create({
      data: { customerId: customer.id, subtotal: 1, totalAmount: 1, shippingCost: 0, deliveryAddress: '1', deliveryState: 'Greater Accra', deliveryArea: 'Accra', tenantId: tenantA, status: 'pending_confirmation', autoConfirmSentAt: new Date() } as any,
    });
    await deliver({ type: 'image', image: { id: '1', mime_type: 'image/jpeg', caption: 'yes' } });
    await deliver({ type: 'image', image: { id: '2', mime_type: 'image/jpeg', caption: 'STOP' } });
    expect((await prismaBase.order.findUniqueOrThrow({ where: { id: order.id } })).status).toBe('pending_confirmation');
    expect((await prismaBase.customer.findUniqueOrThrow({ where: { id: customer.id } })).whatsappOptOut).toBe(false);
  });

  it('a photo with no media id is kept as [image], with no picture', async () => {
    const id = await deliver({ type: 'image', image: { mime_type: 'image/jpeg' } });
    const row = await rowOf(id);
    expect(row.messageBody).toBe('[image]');
    expect((row.metadata as any).media).toBeUndefined();
  });
});

describe('reactions', () => {
  it('marks the message, and has no other effect', async () => {
    const sent = await mkMsg({ direction: 'outbound', status: 'sent', messageBody: 'thank you', metadata: null });
    await prismaBase.conversation.update({ where: { id: convId }, data: { unanswered: false, lastInboundAt: new Date(0) } });
    const rows = await prismaBase.messageLog.count({ where: { tenantId: tenantA } });
    const notices = await prismaBase.notification.count({ where: { tenantId: tenantA } });
    const now = Math.floor(Date.now() / 1000);

    await react(sent.providerMessageId!, '🙏', now);
    const row = await prismaBase.messageLog.findUniqueOrThrow({ where: { id: sent.id } });
    expect(row.status).toBe('sent');
    expect(row.repliedAt).toBeNull();
    expect((row.metadata as any).reaction.emoji).toBe('🙏');
    expect(await prismaBase.messageLog.count({ where: { tenantId: tenantA } })).toBe(rows);
    expect(await prismaBase.notification.count({ where: { tenantId: tenantA } })).toBe(notices);
    const conv = await prismaBase.conversation.findUniqueOrThrow({ where: { id: convId } });
    expect(conv.unanswered).toBe(false);
    expect(conv.lastInboundAt!.getTime()).toBe(0);
    expect(updates()).toHaveLength(1);
    expect((await thread()).find((m) => m.id === sent.id).reaction).toEqual({ emoji: '🙏' });

    const emojiNow = async () => (await thread()).find((m) => m.id === sent.id).reaction?.emoji ?? null;
    await react(sent.providerMessageId!, '👍', now); // same second, another emoji: a change
    expect(await emojiNow()).toBe('👍');
    await react(sent.providerMessageId!, undefined, now + 5); // removed
    expect(await emojiNow()).toBeNull();
    emits = [];
    await react(sent.providerMessageId!, '🙏', now + 2); // a late older "add"
    await react(sent.providerMessageId!, undefined, now + 5); // a repeat
    expect(await emojiNow()).toBeNull();
    expect(updates()).toHaveLength(0);
    await react(sent.providerMessageId!, '❤️', now + 9);
    expect(await emojiNow()).toBe('❤️');
  });

  it('an unknown id, or a message of another store, changes nothing and does not throw', async () => {
    const foreign = await mkMsg({ tenantId: tenantB, conversationId: null, providerMessageId: `foreign-${SUFFIX}` });
    await react(foreign.providerMessageId!, '🙏', Math.floor(Date.now() / 1000));
    await react('wamid.nobody', '🙏', Math.floor(Date.now() / 1000));
    expect((await prismaBase.messageLog.findUniqueOrThrow({ where: { id: foreign.id } })).metadata).toBeNull();
    expect(updates()).toHaveLength(0);
  });
});

describe('capture log (temporary)', () => {
  it('logs the raw message of the set number only', async () => {
    const info = jest.spyOn(logger, 'info');
    const captured = () => info.mock.calls.filter((c: any) => String(c[0]).includes('WhatsApp capture'));
    await deliver({ type: 'text', text: { body: 'hi' } });
    process.env.WHATSAPP_CAPTURE_PHONE = '+233200000000';
    await deliver({ type: 'text', text: { body: 'hi' } });
    expect(captured()).toHaveLength(0);
    process.env.WHATSAPP_CAPTURE_PHONE = PHONE;
    await deliver({ type: 'text', text: { body: 'capture me' } });
    expect(captured()).toHaveLength(1);
    expect(JSON.stringify(captured()[0])).toContain('capture me');
  });
});

describe('sending a photo', () => {
  beforeEach(async () => {
    await prismaBase.conversation.update({ where: { id: convId }, data: { lastInboundAt: new Date() } });
  });
  const lastRow = () => prismaBase.messageLog.findFirstOrThrow({ where: { conversationId: convId, direction: 'outbound' }, orderBy: { id: 'desc' } });

  it('uploads to Meta, sends by id, keeps the id on the row', async () => {
    fetchMock.mockResolvedValueOnce(json({ id: '900' })).mockResolvedValueOnce(json({ messages: [{ id: `out-${SUFFIX}-1` }] }));
    await attachJpeg(reply()).field('body', 'your parcel').expect(201);
    expect(String(fetchMock.mock.calls[0][0])).toContain('/pnid-media/media');
    const form = (fetchMock.mock.calls[0][1] as any).body as FormData;
    expect(form.get('messaging_product')).toBe('whatsapp');
    expect(form.get('type')).toBe('image/jpeg');
    expect((form.get('file') as Blob).size).toBe(jpeg.length);
    expect(JSON.parse((fetchMock.mock.calls[1][1] as any).body)).toMatchObject({ type: 'image', image: { id: '900', caption: 'your parcel' } });
    const row = await lastRow();
    expect(row).toMatchObject({ status: 'sent', messageBody: 'your parcel' });
    expect((row.metadata as any).media).toEqual({ id: '900', kind: 'image', mimeType: 'image/jpeg' });
    expect(updates().length).toBeGreaterThan(0);
  });

  it('sends a photo of real size (the upload arrives in several parts)', async () => {
    fetchMock.mockResolvedValueOnce(json({ id: '902' })).mockResolvedValueOnce(json({ messages: [{ id: `out-${SUFFIX}-big` }] }));
    await attachJpeg(reply(), Buffer.concat([jpeg, Buffer.alloc(600 * 1024)])).expect(201);
  });

  it('sends with no caption', async () => {
    fetchMock.mockResolvedValueOnce(json({ id: '901' })).mockResolvedValueOnce(json({ messages: [{ id: `out-${SUFFIX}-2` }] }));
    await attachJpeg(reply()).expect(201);
    expect(JSON.parse((fetchMock.mock.calls[1][1] as any).body).image).toEqual({ id: '901' });
    expect((await lastRow()).messageBody).toBe('[image]');
  });

  it('a refused send after the upload: the reason in plain words, a failed row with the id', async () => {
    fetchMock.mockResolvedValueOnce(json({ id: '902' })).mockResolvedValueOnce(json({ error: { code: 131047, message: 'x' } }, 400));
    const res = await attachJpeg(reply()).expect(422);
    expect(res.body).toMatchObject({ code: 'PHOTO_NOT_SENT', message: 'More than 24 hours since the customer last wrote. Send a template instead' });
    const row = await lastRow();
    expect(row).toMatchObject({ status: 'failed', errorMessage: res.body.message });
    expect((row.metadata as any).media.id).toBe('902');
  });

  it('a refused upload: a failed row with the marker and no id', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: { code: 131053 } }, 400));
    await attachJpeg(reply()).expect(422);
    const row = await lastRow();
    expect(row.status).toBe('failed');
    expect((row.metadata as any).media).toEqual({ kind: 'image', mimeType: 'image/jpeg' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await thread()).find((m) => m.id === row.id).media).toEqual({ kind: 'image', available: false });
    const res = await request(app).post(`/api/messages/${row.id}/retry`).set(bearer(owner.token));
    expect(res.status).toBe(409);
    const log = await request(app).get('/api/messages/log').set(bearer(owner.token)).expect(200);
    expect(log.body.items.find((i: any) => i.id === row.id).hasMedia).toBe(true);
  });

  it('refuses a closed window, a wrong type, over 5 MB and a template, before any call to Meta', async () => {
    await attachJpeg(reply(), Buffer.from('GIF89a'), 'image/gif').expect(400);
    const big = await attachJpeg(reply(), Buffer.alloc(5 * 1024 * 1024 + 1)).expect(413);
    expect(big.body.code).toBe('IMAGE_TOO_LARGE');
    const both = await attachJpeg(reply()).field('templateId', '1').expect(400);
    expect(both.body.code).toBe('PHOTO_WITH_TEMPLATE');
    await attachJpeg(reply()).field('body', 'x'.repeat(1025)).expect(400);
    await reply().send({}).expect(400);
    await prismaBase.conversation.update({ where: { id: convId }, data: { lastInboundAt: new Date(0) } });
    const closed = await attachJpeg(reply()).expect(422);
    expect(closed.body.code).toBe('WINDOW_CLOSED');
    await attachJpeg(reply(otherRep.token)).expect(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('GET the media of a message', () => {
  let messageId: number;
  beforeAll(async () => {
    messageId = (await mkMsg({ metadata: { media: { id: '555', kind: 'image', mimeType: 'image/jpeg' } } })).id;
  });
  const get = (token = owner.token, mid = messageId) => request(app).get(`/api/conversations/${convId}/messages/${mid}/media`).set(bearer(token));
  const URL_OK = 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=1';

  it('streams the bytes with safe headers, and the token stays on the server', async () => {
    fetchMock.mockResolvedValueOnce(json({ url: URL_OK })).mockResolvedValueOnce(file(jpeg));
    const res = await get(rep.token).buffer(true).expect(200);
    expect(res.body).toEqual(jpeg);
    expect(res.headers['content-type']).toBe('image/jpeg');
    expect(res.headers['cache-control']).toBe('private, max-age=3600');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(JSON.stringify(res.headers)).not.toContain('tok-secret');
    expect((fetchMock.mock.calls[1][1] as any).headers.Authorization).toBe('Bearer tok-secret');
  });

  it('logs where Meta keeps the file for the capture number only, without the token', async () => {
    const info = jest.spyOn(logger, 'info');
    const looked = () => info.mock.calls.filter((c: any) => String(c[0]).includes('media lookup'));
    fetchMock.mockResolvedValueOnce(json({ url: URL_OK })).mockResolvedValueOnce(file(jpeg));
    await get().expect(200);
    expect(looked()).toHaveLength(0);
    process.env.WHATSAPP_CAPTURE_PHONE = PHONE;
    fetchMock.mockResolvedValueOnce(json({ url: URL_OK })).mockResolvedValueOnce(file(jpeg));
    await get().expect(200);
    expect(JSON.stringify(looked())).toContain('lookaside.fbsbx.com');
    expect(JSON.stringify(looked())).not.toContain('tok-secret');
  });

  it('another store and a rep who cannot see the conversation get 404 without a call to Meta', async () => {
    await get(ownerB.token).expect(404);
    await get(otherRep.token).expect(404);
    const elsewhere = await mkMsg({ conversationId: null, metadata: { media: { id: '556', kind: 'image', mimeType: 'image/jpeg' } } });
    await get(owner.token, elsewhere.id).expect(404);
    await get(owner.token, (await mkMsg({ metadata: null })).id).expect(404);
    await get(owner.token, (await mkMsg({ metadata: { media: { id: '../me', kind: 'image' } } })).id).expect(404);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('410 only when Meta says the file is gone', async () => {
    fetchMock.mockResolvedValueOnce(json({ error: { code: 100 } }, 400));
    expect((await get().expect(410)).body.code).toBe('MEDIA_GONE');
    fetchMock.mockReset();
    // A 404 on the download: the id is asked once more
    fetchMock.mockResolvedValueOnce(json({ url: URL_OK })).mockResolvedValueOnce(file(jpeg, 'image/jpeg', 404))
      .mockResolvedValueOnce(json({ url: URL_OK })).mockResolvedValueOnce(file(jpeg, 'image/jpeg', 404));
    await get().expect(410);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('502 for every other failure', async () => {
    for (const answer of [json({}, 500), json({}, 401), json({ error: { code: 190 } }, 400), json({}, 429)]) {
      fetchMock.mockReset().mockResolvedValueOnce(answer);
      expect((await get().expect(502)).body.code).toBe('MEDIA_UNAVAILABLE');
    }
    fetchMock.mockReset().mockRejectedValueOnce(new Error('timeout'));
    await get().expect(502);
    for (const bad of [file(jpeg, 'image/svg+xml'), file(jpeg, 'text/html'), new Response('x', { headers: { 'Content-Type': 'image/png', 'Content-Length': String(6 * 1024 * 1024) } })]) {
      fetchMock.mockReset().mockResolvedValueOnce(json({ url: URL_OK })).mockResolvedValueOnce(bad);
      await get().expect(502);
    }
  });

  it('never sends the token to a host that is not allowed', async () => {
    for (const url of ['https://evil.example/x', 'https://evilfbsbx.com/x', 'http://lookaside.fbsbx.com/x']) {
      fetchMock.mockReset().mockResolvedValueOnce(json({ url }));
      await get().expect(502);
      expect(fetchMock).toHaveBeenCalledTimes(1);
    }
    process.env.WHATSAPP_MEDIA_HOSTS = 'media.example';
    fetchMock.mockReset().mockResolvedValueOnce(json({ url: 'https://cdn.media.example/x' })).mockResolvedValueOnce(file(jpeg));
    await get().expect(200);
  });

  it('cuts a stream that grows over 5 MB', async () => {
    fetchMock.mockResolvedValueOnce(json({ url: URL_OK })).mockResolvedValueOnce(file(Buffer.alloc(5 * 1024 * 1024 + 1)));
    await expect(get().buffer(true).then((r) => r.body.length)).rejects.toThrow();
  });
});

describe('live updates', () => {
  const ROOMS = () => [`t:${tenantA}:role:super_admin`, `t:${tenantA}:role:admin`, `t:${tenantA}:role:manager`, `t:${tenantA}:user:${rep.id}`];

  it('a new customer message: the managers and the permitted rep of this store, the id only', async () => {
    await prismaBase.conversation.update({ where: { id: convId }, data: { assignedToId: rep.id } });
    await deliver({ type: 'text', text: { body: 'secret words' } });
    const last = updates().at(-1)!;
    expect(last.data).toEqual({ conversationId: convId });
    expect(last.rooms).toEqual(ROOMS());
  });

  it('a delivery status change, also of a row with no conversation id', async () => {
    for (const conversationId of [convId, null]) {
      const sent = await mkMsg({ conversationId, direction: 'outbound', status: 'sent', metadata: { to: FROM } });
      emits = [];
      const record = (status: 'delivered' | 'read') => messageStatus.record('whatsapp_cloud', sent.providerMessageId!, status, new Date(), {}, { tenantId: tenantA });
      await record('delivered');
      await record('delivered');
      await record('read');
      expect(updates().map((e) => e.data.conversationId)).toEqual([convId, convId]);
    }
  });

  it('a socket failure never fails the webhook', async () => {
    (getSocketInstance as jest.Mock).mockReturnValue({ to: () => { throw new Error('socket down'); } });
    const id = await deliver({ type: 'text', text: { body: 'still saved' } });
    expect((await rowOf(id)).messageBody).toBe('still saved');
  });
});
