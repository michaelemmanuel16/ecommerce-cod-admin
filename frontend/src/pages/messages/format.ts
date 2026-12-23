// Display-only helpers for Messages. Nothing here calculates a figure: it turns API values into words.
import type { TagTone } from '../../components/ui-v2';
import type { Channel, MessageStatus, ThreadMessage } from './types';

export const CHANNEL_LABEL: Record<Channel, string> = { whatsapp: 'WhatsApp', sms: 'SMS', email: 'Email' };

export const STATUS_LABEL: Record<MessageStatus, string> = {
  pending: 'Sending',
  sent: 'Sent',
  delivered: 'Delivered',
  read: 'Read',
  failed: 'Failed',
  replied: 'Replied',
  skipped: 'Not sent',
};

export const STATUS_TONE: Record<MessageStatus, TagTone> = { pending: 'warn', sent: 'n', delivered: 'ok', read: 'ok', failed: 'bad', replied: 'v', skipped: 'n' };

const MEDIA_LABEL = { image: 'Photo', sticker: 'Sticker', video: 'Video', audio: 'Audio', document: 'Document' } as const;

/** What a message is, in one or two words, for one with no text of its own. '' for a plain text message. */
export const messageLabel = ({ media, location, contacts }: Pick<ThreadMessage, 'media' | 'location' | 'contacts'>): string => {
  if (media) return media.kind === 'audio' && media.voice ? 'Voice message' : MEDIA_LABEL[media.kind];
  if (location) return 'Location';
  return contacts?.length ? 'Contact' : '';
};

export const initials = (name: string): string => {
  const parts = name.replace(/[^\p{L}\p{N} ]/gu, ' ').trim().split(/\s+/).filter(Boolean);
  return ((parts[0]?.[0] ?? '') + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase() || '#';
};

/** 94 -> "94%", null -> a dash (nothing was sent). */
export const rateText = (n: number | null | undefined): string => (n === null || n === undefined ? '-' : `${n}%`);

/** A provider's raw answer can run to hundreds of characters; the row shows the start of it and the title holds all of it. */
const REASON_MAX = 120;
export const clipReason = (text: string) => (text.length > REASON_MAX ? `${text.slice(0, REASON_MAX).trimEnd()}...` : text);
