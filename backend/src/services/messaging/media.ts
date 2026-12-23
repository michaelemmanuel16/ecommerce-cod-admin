/** What a row keeps about a WhatsApp file (`metadata.media`). The file itself is never stored. */
export interface MessageMedia {
  /** Meta's media id. Absent on an outbound row whose upload did not happen. */
  id?: string;
  kind: MediaKind;
  mimeType: string;
  animated?: boolean;
  /** Audio that is a voice note. */
  voice?: boolean;
  /** Documents only. */
  filename?: string;
}

export type MediaKind = 'image' | 'sticker' | 'video' | 'audio' | 'document';
/** The kinds a reply can send. */
export type SendKind = 'image' | 'video' | 'document';

export interface MessageLocation {
  latitude: number;
  longitude: number;
  name?: string;
  address?: string;
}

export interface MessageContact {
  name: string;
  phones: string[];
}

const MB = 1024 * 1024;
const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const VIDEO_TYPES = ['video/mp4', 'video/3gpp'];
/** The document types we take, and the extension each one must carry. */
const DOCUMENT_EXTENSIONS: Record<string, string> = {
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  // A customer can send a photo "as a document": it is saved as a file, never shown in the page
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
};
const DOCUMENT_TYPES = Object.keys(DOCUMENT_EXTENSIONS);
const FILENAME_MAX = 120;

export const documentExtension = (mimeType: string | undefined): string | null =>
  DOCUMENT_EXTENSIONS[(mimeType ?? '').split(';')[0].trim().toLowerCase()] ?? null;

/**
 * A document name that is safe to show and to save: the sender chooses it, and staff download the file. No control,
 * hidden or direction characters, no path separators, and the extension always fits the type.
 */
export function safeFilename(name: unknown, mimeType: string | undefined): string {
  const ext = documentExtension(mimeType);
  if (!ext) return 'Document';
  const clean = String(name ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069/\\]|\p{Surrogate}/gu, '')
    .trim();
  const has = clean.toLowerCase().endsWith(`.${ext}`);
  const suffix = has ? clean.slice(-(ext.length + 1)) : `.${ext}`;
  // By code point, so a cut never leaves half a character
  const stem = Array.from(has ? clean.slice(0, -suffix.length) : clean).slice(0, FILENAME_MAX - suffix.length).join('').trim();
  return `${stem || 'Document'}${suffix}`;
}

/** What a file may be when it comes back from Meta (never SVG or HTML), and how big. Meta's own limits. */
export const MEDIA_RULES: Record<MediaKind, { types: string[]; maxBytes: number }> = {
  image: { types: PHOTO_TYPES, maxBytes: 5 * MB },
  sticker: { types: PHOTO_TYPES, maxBytes: 5 * MB },
  video: { types: VIDEO_TYPES, maxBytes: 16 * MB },
  audio: { types: ['audio/aac', 'audio/amr', 'audio/mpeg', 'audio/mp4', 'audio/ogg'], maxBytes: 16 * MB },
  document: { types: DOCUMENT_TYPES, maxBytes: 100 * MB },
};

/** What a reply may send. A document is capped below Meta's 100 MB: the server takes 20 MB a request. */
export const SEND_RULES: Record<SendKind, { types: string[]; maxBytes: number }> = {
  image: { types: ['image/jpeg', 'image/png'], maxBytes: 5 * MB },
  video: { types: VIDEO_TYPES, maxBytes: 16 * MB },
  document: { types: DOCUMENT_TYPES.filter((type) => !type.startsWith('image/')), maxBytes: 16 * MB },
};

export const sendKindOf = (mimeType: string): SendKind | null =>
  (Object.keys(SEND_RULES) as SendKind[]).find((kind) => SEND_RULES[kind].types.includes(mimeType)) ?? null;

/** The word for a kind in a message to a person. */
export const noun = (kind: MediaKind | undefined): string => (!kind || kind === 'image' || kind === 'sticker' ? 'photo' : 'file');

export const mediaOf = (metadata: unknown): MessageMedia | null =>
  (metadata as { media?: MessageMedia } | null)?.media ?? null;

const extrasOf = (metadata: unknown) => metadata as { location?: MessageLocation; contacts?: MessageContact[] } | null;

/** The text of a row. A file, location or contact with no text stores `[image]`, `[location]`, ..., which is not text to show. */
export function captionOf(row: { messageBody: string; metadata: unknown }): string {
  const extras = extrasOf(row.metadata);
  const kind = mediaOf(row.metadata)?.kind ?? (extras?.location ? 'location' : extras?.contacts ? 'contacts' : null);
  return kind && row.messageBody === `[${kind}]` ? '' : row.messageBody;
}

const LABELS: Record<MediaKind, string> = { image: 'Photo', sticker: 'Sticker', video: 'Video', audio: 'Audio', document: 'Document' };

/** The one line shown for a row in a list or a notification: the text or caption, else what the row holds. */
export function previewText(row: { messageBody: string; metadata: unknown }): string {
  const text = captionOf(row);
  if (text) return text;
  const extras = extrasOf(row.metadata);
  if (extras?.location) return 'Location';
  if (extras?.contacts) return 'Contact';
  const media = mediaOf(row.metadata);
  if (media?.voice) return 'Voice message';
  return media?.filename || LABELS[media?.kind ?? 'image'];
}

/**
 * Temporary (remove once the real Meta payloads are read): the one test number whose raw inbound messages and
 * media answers are logged. A full international number in WHATSAPP_CAPTURE_PHONE; empty = off.
 */
export function isCapturePhone(phone: string): boolean {
  const wanted = (process.env.WHATSAPP_CAPTURE_PHONE || '').replace(/\D/g, '');
  return !!wanted && phone.replace(/\D/g, '') === wanted;
}
