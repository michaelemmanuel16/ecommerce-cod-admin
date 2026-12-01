import { isStorageUrl } from '../config/r2';

const UPLOAD_EXTENSIONS = 'jpg|jpeg|png|webp|gif|pdf';
const UPLOAD_EXT = new RegExp(`\\.(${UPLOAD_EXTENSIONS})$`, 'i');
/** What POST /api/upload returns without R2: /uploads/<slug>-<ms>-<random>.<ext>. */
const LOCAL_UPLOAD = new RegExp(`^/uploads/[a-z0-9_-]+-\\d+-\\d+\\.(${UPLOAD_EXTENSIONS})$`, 'i');

/**
 * True for a link POST /api/upload could have returned: a local upload path, or an https address on our own
 * storage (R2) with an image or PDF extension. Anything else is false (stored XSS guard).
 * SECURITY: this is the only strict guard for receipt URLs: the DB check `valid_receipt_url` on agent_deposits allows any
 * `https://` address, so every path that writes `receipt_url` must call this first.
 */
export function isUploadedFileUrl(input: unknown): input is string {
  if (typeof input !== 'string') return false;
  if (LOCAL_UPLOAD.test(input)) return true;
  // The raw text is checked: URL parsing would quietly resolve a ".." segment away.
  return isStorageUrl(input) && !input.includes('..') && UPLOAD_EXT.test(new URL(input).pathname);
}
