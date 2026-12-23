/** What each kind of inbound WhatsApp message is read as, and its one-line preview. */
import { describe, it, expect } from '@jest/globals';
import '../mocks/logger.mock';
import { whatsappCloudProvider } from '../../services/messaging/providers/whatsappCloudProvider';
import { captionOf, previewText, safeFilename } from '../../services/messaging/media';

const parse = (message: Record<string, unknown>) => whatsappCloudProvider.parseInbound!({
  body: { entry: [{ changes: [{ field: 'messages', value: { messages: [{ from: '233000000000', id: 'w1', timestamp: '1700000000', ...message }] } }] }] },
})[0];
const file = { sha256: 'x', id: '123', url: 'https://lookaside.fbsbx.com/x' };

describe('parseInbound', () => {
  it('reads the payloads seen from Meta: image, animated sticker, video, album marker', () => {
    expect(parse({ type: 'image', image: { ...file, caption: 'i love these', mime_type: 'image/jpeg' } }))
      .toMatchObject({ caption: 'i love these', media: { id: '123', kind: 'image', mimeType: 'image/jpeg' } });
    expect(parse({ type: 'sticker', sticker: { ...file, mime_type: 'image/webp', animated: true } }).media)
      .toEqual({ id: '123', kind: 'sticker', mimeType: 'image/webp', animated: true });
    expect(parse({ type: 'video', video: { ...file, mime_type: 'video/mp4' } }).media).toEqual({ id: '123', kind: 'video', mimeType: 'video/mp4' });
    const unsupported = { type: 'unsupported', errors: [{ code: 131051, title: 'Message type unknown' }] };
    expect(parse({ ...unsupported, unsupported: { type: 'album', raw_type: 'album' } }).albumMarker).toBe(true);
    expect(parse({ ...unsupported, unsupported: { type: 'poll', raw_type: 'poll' } }).albumMarker).toBeUndefined();
  });

  it('reads audio and voice notes, and a document with its name and caption', () => {
    const voice = parse({ type: 'audio', audio: { ...file, mime_type: 'audio/ogg; codecs=opus', voice: true } });
    expect(voice.media).toMatchObject({ kind: 'audio', voice: true });
    expect(parse({ type: 'audio', audio: { ...file, mime_type: 'audio/mpeg' } }).media!.voice).toBe(false);
    expect(parse({ type: 'document', document: { ...file, mime_type: 'application/pdf', filename: 'receipt.pdf', caption: 'paid' } }))
      .toMatchObject({ caption: 'paid', media: { kind: 'document', filename: 'receipt.pdf' } });
    expect(parse({ type: 'video', video: { ...file, mime_type: 'video/mp4', caption: 'look' } }).caption).toBe('look');
  });

  it('reads a location and contacts', () => {
    expect(parse({ type: 'location', location: { latitude: 5.6, longitude: -0.19, name: 'Shop', address: 'Accra' } }).location)
      .toEqual({ latitude: 5.6, longitude: -0.19, name: 'Shop', address: 'Accra' });
    expect(parse({ type: 'location', location: {} }).location).toBeUndefined();
    expect(parse({ type: 'contacts', contacts: [{ name: { formatted_name: 'Ama' }, phones: [{ phone: '+233 00 000 0000' }, { wa_id: '233000000001' }] }] }).contacts)
      .toEqual([{ name: 'Ama', phones: ['+233 00 000 0000', '233000000001'] }]);
  });
});

describe('preview of a row', () => {
  const of = (metadata: unknown, messageBody: string) => previewText({ messageBody, metadata });
  const media = (kind: string, extra: object = {}) => ({ media: { id: '1', kind, mimeType: '', ...extra } });

  it('says what the row holds, and a caption wins', () => {
    expect(of(media('image'), '[image]')).toBe('Photo');
    expect(of(media('sticker'), '[sticker]')).toBe('Sticker');
    expect(of(media('video'), '[video]')).toBe('Video');
    expect(of(media('audio', { voice: true }), '[audio]')).toBe('Voice message');
    expect(of(media('audio'), '[audio]')).toBe('Audio');
    expect(of(media('document'), '[document]')).toBe('Document');
    expect(of(media('document', { filename: 'a.pdf' }), '[document]')).toBe('a.pdf');
    expect(of(media('document', { filename: 'a.pdf' }), 'the invoice')).toBe('the invoice');
    expect(of({ location: {} }, '[location]')).toBe('Location');
    expect(of({ contacts: [] }, '[contacts]')).toBe('Contact');
    expect(captionOf({ messageBody: '[video]', metadata: media('video') })).toBe('');
    expect(captionOf({ messageBody: '[location]', metadata: {} })).toBe('[location]');
  });
});

describe('safeFilename', () => {
  const pdf = (name: unknown) => safeFilename(name, 'application/pdf');

  it('drops control, direction, zero-width characters and path separators', () => {
    expect(pdf(' ../..\\etc/in\u0000vo\r\nice\u202Egpj\u2066\u200B.pdf ')).toBe('....etcinvoicegpj.pdf');
    expect(pdf('a\ud800b.pdf')).toBe('ab.pdf');
    expect(pdf('Reçu 😀.PDF')).toBe('Reçu 😀.PDF');
  });

  it('forces the extension of the type', () => {
    expect(pdf('invoice.pdf.exe')).toBe('invoice.pdf.exe.pdf');
    expect(safeFilename('sheet', 'application/vnd.ms-excel')).toBe('sheet.xls');
    // A photo sent "as a document"
    expect(safeFilename('IMG_1.jpg', 'image/jpeg')).toBe('IMG_1.jpg');
    expect(safeFilename('notes.TXT', 'text/plain; charset=utf-8')).toBe('notes.TXT');
  });

  it('names an empty one Document, and gives no extension to an unknown type', () => {
    expect(pdf(undefined)).toBe('Document.pdf');
    expect(pdf(' \u200B/ ')).toBe('Document.pdf');
    expect(pdf('.pdf')).toBe('Document.pdf');
    expect(safeFilename('run.exe', 'application/x-msdownload')).toBe('Document');
  });

  it('is at most 120 characters, extension included', () => {
    for (const name of ['x'.repeat(300), `${'x'.repeat(300)}.pdf`]) {
      expect(pdf(name)).toBe(`${'x'.repeat(116)}.pdf`);
    }
  });

  it('is used when a document is read', () => {
    expect(parse({ type: 'document', document: { ...file, mime_type: 'application/pdf', filename: 'a/b\u202E.exe' } }).media!.filename).toBe('ab.exe.pdf');
    expect(parse({ type: 'document', document: { ...file, mime_type: 'application/zip', filename: 'a.zip' } }).media!.filename).toBe('Document');
  });
});
