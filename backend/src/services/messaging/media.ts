/** What a row keeps about a WhatsApp photo or sticker (`metadata.media`). The file itself is never stored. */
export interface MessageMedia {
  /** Meta's media id. Absent on an outbound row whose upload did not happen. */
  id?: string;
  kind: 'image' | 'sticker';
  mimeType: string;
  animated?: boolean;
}

export const mediaOf = (metadata: unknown): MessageMedia | null =>
  (metadata as { media?: MessageMedia } | null)?.media ?? null;

/** The text of a row. A media row with no caption stores `[image]` or `[sticker]`, which is not text to show. */
export function captionOf(row: { messageBody: string; metadata: unknown }): string {
  const media = mediaOf(row.metadata);
  return media && row.messageBody === `[${media.kind}]` ? '' : row.messageBody;
}

/** The one line shown for a row in a list or a notification: the text or caption, else "Photo" or "Sticker". */
export function previewText(row: { messageBody: string; metadata: unknown }): string {
  const media = mediaOf(row.metadata);
  return captionOf(row) || (media?.kind === 'sticker' ? 'Sticker' : 'Photo');
}

/**
 * Temporary (remove once the real Meta payloads are read): the one test number whose raw inbound messages and
 * media answers are logged. A full international number in WHATSAPP_CAPTURE_PHONE; empty = off.
 */
export function isCapturePhone(phone: string): boolean {
  const wanted = (process.env.WHATSAPP_CAPTURE_PHONE || '').replace(/\D/g, '');
  return !!wanted && phone.replace(/\D/g, '') === wanted;
}
