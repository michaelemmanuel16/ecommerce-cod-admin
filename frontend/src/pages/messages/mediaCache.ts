// The files of the open session, kept in memory so each one is asked for once. Nothing is stored on disk.
import { useEffect, useRef, useState } from 'react';
import { messagesService } from '../../services/messages.service';

/** Past this, the oldest files that nothing is showing are dropped. */
export const MEDIA_CACHE_MAX_BYTES = 150 * 1024 * 1024;

const kept = new Map<string, { url: string; size: number }>(); // oldest first
const asked = new Map<string, Promise<string>>();
const shown = new Map<string, number>(); // how many mounted components use each file
let total = 0;
let session = 0; // goes up at each sign-out, so a late answer is not kept for the next person

const keyOf = (conversationId: number, messageId: number) => `${conversationId}:${messageId}`;

function keep(key: string, blob: Blob): string {
  const have = kept.get(key);
  if (have) return have.url;
  const url = URL.createObjectURL(blob);
  const size = blob?.size ?? 0;
  kept.set(key, { url, size });
  total += size;
  for (const [old, file] of kept) {
    if (total <= MEDIA_CACHE_MAX_BYTES) break;
    if (old === key || shown.has(old)) continue;
    URL.revokeObjectURL(file.url);
    kept.delete(old);
    total -= file.size;
  }
  return url;
}

export const peekMedia = (conversationId: number, messageId: number): string | undefined => kept.get(keyOf(conversationId, messageId))?.url;

/** A file this browser already has (one just sent). */
export const seedMedia = (conversationId: number, messageId: number, blob: Blob): void => { keep(keyOf(conversationId, messageId), blob); };

/** The object URL of a file. Two askers share one request; a failed one is not kept, so it can be tried again. */
export function loadMedia(conversationId: number, messageId: number): Promise<string> {
  const key = keyOf(conversationId, messageId);
  const have = kept.get(key);
  if (have) return Promise.resolve(have.url);
  let request = asked.get(key);
  if (!request) {
    const from = session;
    const mine: Promise<string> = messagesService.getMedia(conversationId, messageId).then((blob) => {
      if (from !== session) throw new Error('signed out');
      return keep(key, blob);
    }).finally(() => { if (asked.get(key) === mine) asked.delete(key); });
    request = mine;
    asked.set(key, request);
  }
  return request;
}

/** While held, the file's URL is not revoked. Returns the release. */
export function retainMedia(conversationId: number, messageId: number): () => void {
  const key = keyOf(conversationId, messageId);
  shown.set(key, (shown.get(key) ?? 0) + 1);
  return () => {
    const left = (shown.get(key) ?? 1) - 1;
    if (left > 0) shown.set(key, left);
    else shown.delete(key);
  };
}

/** At sign-in and sign-out: the next person must not get the last person's files. */
export function clearMediaCache(): void {
  session += 1;
  kept.forEach((file) => URL.revokeObjectURL(file.url));
  kept.clear();
  asked.clear();
  shown.clear();
  total = 0;
}

export type FileState = { kind: 'idle' | 'loading' | 'gone' | 'failed' } | { kind: 'ready'; url: string };

export const failedState = (err: unknown): FileState => ({ kind: (err as { response?: { status?: number } })?.response?.status === 410 ? 'gone' : 'failed' });

/** A photo, sticker or video: asked for only when its box is on screen. One already in the cache shows at once. */
export function useFileOnScreen(conversationId: number, messageId: number) {
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<FileState>(() => {
    const url = peekMedia(conversationId, messageId);
    return url ? { kind: 'ready', url } : { kind: 'loading' };
  });

  useEffect(() => retainMedia(conversationId, messageId), [conversationId, messageId]);

  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const seen = new IntersectionObserver((entries) => {
      if (entries.some((e) => e.isIntersecting)) { setVisible(true); seen.disconnect(); }
    }, { root: el.closest('.msgs'), rootMargin: '120px' });
    seen.observe(el);
    return () => seen.disconnect();
  }, []);

  useEffect(() => {
    if (!visible) return;
    // Another asker (a quote, a send) may have put it in the cache after this box was made
    const have = peekMedia(conversationId, messageId);
    if (have) { setState({ kind: 'ready', url: have }); return; }
    let live = true;
    setState({ kind: 'loading' });
    loadMedia(conversationId, messageId).then(
      (url) => { if (live) setState({ kind: 'ready', url }); },
      (err) => { if (live) setState(failedState(err)); },
    );
    return () => { live = false; };
  }, [visible, attempt, conversationId, messageId]);

  return { box, state, retry: () => setAttempt((n) => n + 1) };
}
