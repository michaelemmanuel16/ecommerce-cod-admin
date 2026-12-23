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

describe('albums, quotes and the thread fields', () => {
  const album = () => deliver({ type: 'unsupported', errors: [{ code: 131051 }], unsupported: { type: 'album', raw_type: 'album' } });
  const photo = () => deliver({ type: 'image', image: { id: '31', mime_type: 'image/jpeg' } });
  const video = () => deliver({ type: 'video', video: { id: '32', mime_type: 'video/mp4' } });
  const albumOf = async (id: string) => ((await rowOf(id)).metadata as any).albumId;

  it('the marker stores no row; the photos and videos after it share its id until something else comes', async () => {
    const rows = await prismaBase.messageLog.count({ where: { tenantId: tenantA } });
    const marker = await album();
    expect(await prismaBase.messageLog.count({ where: { tenantId: tenantA } })).toBe(rows);
    const first = await photo();
    const sticker = await deliver({ type: 'sticker', sticker: { id: '33', mime_type: 'image/webp' } });
    const second = await video();
    expect(await albumOf(first)).toBe(marker);
    expect(await albumOf(second)).toBe(marker);
    expect(await albumOf(sticker)).toBeUndefined();
    await deliver({ type: 'text', text: { body: 'that was all' } });
    expect(await albumOf(await photo())).toBeUndefined();
    const shown = (await thread()).filter((m) => m.albumId === marker);
    expect(shown.map((m) => m.media.kind)).toEqual(['image', 'video']);
  });

  it('another unsupported message is stored as before', async () => {
    const id = await deliver({ type: 'unsupported', unsupported: { type: 'poll' } });
    expect((await rowOf(id)).messageBody).toBe('[unsupported]');
  });

  it('quoted only when the customer quoted a message we have', async () => {
    const sent = await mkMsg({ direction: 'outbound', status: 'sent', messageBody: 'hello', metadata: { to: FROM } });
    const quoting = await deliver({ type: 'text', text: { body: 'this one' }, context: { id: sent.providerMessageId } });
    const unknown = await deliver({ type: 'text', text: { body: 'that one' }, context: { id: 'wamid.nobody' } });
    const plain = await deliver({ type: 'text', text: { body: 'plain' } });
    const shown = await thread();
    const of = async (id: string) => { const rowId = (await rowOf(id)).id; return shown.find((m) => m.id === rowId); };
    expect((await of(quoting)).quoted).toBe(true);
    expect((await of(unknown)).quoted).toBe(false);
    expect((await of(plain)).quoted).toBe(false);
    expect((await of(plain)).inReplyToId).not.toBeNull();
  });

  it('location, contacts and documents come with their own fields', async () => {
    const at = await deliver({ type: 'location', location: { latitude: 5.6, longitude: -0.19, name: 'Shop' } });
    const card = await deliver({ type: 'contacts', contacts: [{ name: { formatted_name: 'Ama' }, phones: [{ phone: '+233000000000' }] }] });
    const doc = await deliver({ type: 'document', document: { id: '34', mime_type: 'application/pdf', filename: 'receipt.pdf' } });
    const voice = await deliver({ type: 'audio', audio: { id: '35', mime_type: 'audio/ogg; codecs=opus', voice: true } });
    expect((await rowOf(at)).messageBody).toBe('[location]');
    expect((await rowOf(card)).messageBody).toBe('[contacts]');
    const shown = await thread();
    const of = async (id: string) => { const rowId = (await rowOf(id)).id; return shown.find((m) => m.id === rowId); };
    expect(await of(at)).toMatchObject({ messageBody: '', media: null, location: { latitude: 5.6, longitude: -0.19, name: 'Shop' }, contacts: null });
    expect(await of(card)).toMatchObject({ messageBody: '', location: null, contacts: [{ name: 'Ama', phones: ['+233000000000'] }] });
    expect(await of(doc)).toMatchObject({ messageBody: '', media: { kind: 'document', available: true, voice: false, filename: 'receipt.pdf' } });
    expect(await of(voice)).toMatchObject({ media: { kind: 'audio', voice: true } });
    const list = await request(app).get(`/api/conversations/${convId}`).set(bearer(owner.token)).expect(200);
    expect(list.body.lastMessagePreview).toBe('Voice message');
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
    expect((await thread()).find((m) => m.id === row.id).media).toEqual({ kind: 'image', mimeType: 'image/jpeg', available: false, voice: false, filename: null });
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

describe('sending a video or a document', () => {
  beforeEach(async () => {
    await prismaBase.conversation.update({ where: { id: convId }, data: { lastInboundAt: new Date() } });
  });
  const lastRow = () => prismaBase.messageLog.findFirstOrThrow({ where: { conversationId: convId, direction: 'outbound' }, orderBy: { id: 'desc' } });
  const big = Buffer.alloc(600 * 1024, 1);
  const attach = (field: string, buffer: Buffer, contentType: string, filename = 'a.bin') => reply().attach(field, buffer, { filename, contentType });
  const accept = (n: string) => fetchMock.mockResolvedValueOnce(json({ id: `7${n}` })).mockResolvedValueOnce(json({ messages: [{ id: `out-${SUFFIX}-file-${n}` }] }));

  it('sends a video of real size with a caption and an album id', async () => {
    accept('1');
    await attach('file', big, 'video/mp4', 'clip.mp4').field('body', 'watch').field('albumId', 'abc-123').expect(201);
    expect((fetchMock.mock.calls[0][1] as any).body.get('type')).toBe('video/mp4');
    expect(JSON.parse((fetchMock.mock.calls[1][1] as any).body)).toMatchObject({ type: 'video', video: { id: '71', caption: 'watch' } });
    const row = await lastRow();
    expect(row).toMatchObject({ status: 'sent', messageBody: 'watch' });
    expect(row.metadata).toMatchObject({ albumId: 'abc-123', media: { id: '71', kind: 'video', mimeType: 'video/mp4' } });
    expect((await thread()).find((m) => m.id === row.id)).toMatchObject({ albumId: 'abc-123', media: { kind: 'video', filename: null } });
  });

  it('sends a document of real size under its own name', async () => {
    accept('2');
    await attach('file', big, 'application/pdf', 'Reçu 1.pdf').expect(201);
    expect(((fetchMock.mock.calls[0][1] as any).body.get('file') as any).name).toBe('Reçu 1.pdf');
    expect(JSON.parse((fetchMock.mock.calls[1][1] as any).body).document).toEqual({ id: '72', filename: 'Reçu 1.pdf' });
    const row = await lastRow();
    expect(row.messageBody).toBe('[document]');
    expect((row.metadata as any).media).toEqual({ id: '72', kind: 'document', mimeType: 'application/pdf', filename: 'Reçu 1.pdf' });
    expect((row.metadata as any).albumId).toBeUndefined();
  });

  it('a photo in the new field, and a video in the old one, are sent as what they are', async () => {
    accept('3');
    await attach('file', jpeg, 'image/jpeg').expect(201);
    expect(JSON.parse((fetchMock.mock.calls[1][1] as any).body).type).toBe('image');
    fetchMock.mockReset();
    accept('4');
    await attach('image', jpeg, 'video/3gpp').expect(201);
    expect(JSON.parse((fetchMock.mock.calls[1][1] as any).body).type).toBe('video');
  });

  it('a refused file says "file"', async () => {
    fetchMock.mockResolvedValueOnce(json({ id: '75' })).mockRejectedValueOnce(Object.assign(new Error('slow'), { name: 'TimeoutError' }));
    const res = await attach('file', jpeg, 'application/pdf').expect(422);
    expect(res.body).toMatchObject({ code: 'PHOTO_NOT_SENT', message: expect.stringContaining('The file may have been sent') });
  });

  it('refuses a wrong type, a file over its limit, two files, a template and a bad album id, before any call to Meta', async () => {
    const code = async (r: request.Test, status: number) => (await r.expect(status)).body.code;
    expect(await code(attach('file', jpeg, 'application/zip'), 400)).toBe('INVALID_FILE_TYPE');
    expect(await code(attach('image', jpeg, 'application/zip'), 400)).toBe('INVALID_IMAGE_TYPE');
    const overPhoto = Buffer.alloc(5 * 1024 * 1024 + 1);
    expect(await code(attach('file', overPhoto, 'image/png'), 413)).toBe('FILE_TOO_LARGE');
    const over = Buffer.alloc(16 * 1024 * 1024 + 1);
    expect(await code(attach('file', over, 'video/mp4'), 413)).toBe('FILE_TOO_LARGE');
    expect(await code(attach('image', over, 'image/jpeg'), 413)).toBe('IMAGE_TOO_LARGE');
    expect(await code(attach('file', jpeg, 'image/jpeg').attach('image', jpeg, { filename: 'b.jpg', contentType: 'image/jpeg' }), 400)).toBe('UPLOAD_ERROR');
    expect(await code(attach('file', jpeg, 'application/pdf').field('templateId', '1'), 400)).toBe('PHOTO_WITH_TEMPLATE');
    await attach('file', jpeg, 'video/mp4').field('albumId', 'x'.repeat(65)).expect(400);
    await attach('file', jpeg, 'video/mp4').field('albumId', 'a b').expect(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('GET a video, audio or document', () => {
  const URL_OK = 'https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=2';
  const get = async (media: Record<string, unknown>) => {
    const id = (await mkMsg({ messageBody: `[${media.kind}]`, metadata: { media: { id: '600', ...media } } })).id;
    return request(app).get(`/api/conversations/${convId}/messages/${id}/media`).set(bearer(owner.token));
  };
  const answer = (response: Response) => fetchMock.mockReset().mockResolvedValueOnce(json({ url: URL_OK })).mockResolvedValueOnce(response);

  it('streams each with its type; only a document is an attachment', async () => {
    for (const [kind, type] of [['video', 'video/mp4'], ['audio', 'audio/ogg']]) {
      answer(file(Buffer.alloc(6 * 1024 * 1024), type));
      const res = await get({ kind });
      expect(res.status).toBe(200);
      expect(res.headers['content-type']).toBe(type);
      expect(res.headers['content-disposition']).toBeUndefined();
    }
    answer(file(Buffer.from('%PDF'), 'application/pdf'));
    const res = await get({ kind: 'document', mimeType: 'application/pdf', filename: '../up/a"b\r\n\u202E.exe' });
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe('attachment; filename="..upa\\"b.exe.pdf"');
    answer(file(Buffer.from('x'), 'text/plain'));
    expect((await get({ kind: 'document', mimeType: 'text/plain' })).headers['content-disposition']).toBe('attachment; filename="Document.txt"');
  });

  it('never serves a document of a type it does not know, and shows it with no extension', async () => {
    answer(file(Buffer.from('%PDF'), 'application/pdf'));
    const res = await get({ kind: 'document', mimeType: 'application/zip', filename: 'a.zip' });
    expect(res.status).toBe(502);
    expect(fetchMock).not.toHaveBeenCalled();
    expect((await thread()).at(-1).media.filename).toBe('Document');
  });

  it('refuses a type of another kind and a file over the limit of its kind, and says "file"', async () => {
    const over = (type: string, mb: number) => new Response('x', { headers: { 'Content-Type': type, 'Content-Length': String(mb * 1024 * 1024 + 1) } });
    for (const [kind, response] of [
      ['video', file(jpeg, 'image/jpeg')], ['audio', file(jpeg, 'video/mp4')], ['document', file(jpeg, 'text/html')],
      ['video', over('video/mp4', 16)], ['audio', over('audio/mpeg', 16)], ['document', over('application/pdf', 100)],
    ] as Array<[string, Response]>) {
      answer(response);
      const res = await get({ kind, ...(kind === 'document' ? { mimeType: 'application/pdf' } : {}) });
      expect(res.status).toBe(502);
      expect(res.body.message).toBe('Could not load the file');
    }
    fetchMock.mockReset().mockResolvedValueOnce(json({ error: { code: 100 } }, 400));
    expect((await get({ kind: 'video' })).body).toMatchObject({ code: 'MEDIA_GONE', message: 'This file is no longer available' });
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
