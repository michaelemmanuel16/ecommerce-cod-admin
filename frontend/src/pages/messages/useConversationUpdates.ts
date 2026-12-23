import { useEffect, useRef } from 'react';
import { getSocket } from '../../services/socket';

/** One reply can send two events, and a bulk send many: one reload answers all that arrive in this time. */
export const LIVE_REFRESH_MS = 400;

/**
 * Runs `reload` when the server says a conversation changed (only `conversationId` when it is given), when the socket
 * connects again and when the person comes back to the tab. There is no timer poll.
 */
export function useConversationUpdates(reload: () => unknown, conversationId?: number) {
  const latest = useRef(reload);
  latest.current = reload;
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    // A wait that is already running is not restarted, so a steady stream of events cannot hold the reload back
    const refresh = () => {
      timer ??= setTimeout(() => { timer = undefined; void latest.current(); }, LIVE_REFRESH_MS);
    };
    const onEvent = (e: { conversationId: number }) => {
      if (conversationId === undefined || e.conversationId === conversationId) refresh();
    };
    const onVisible = () => { if (document.visibilityState === 'visible') refresh(); };
    const socket = getSocket();
    socket?.on('conversation:updated', onEvent);
    socket?.on('connect', refresh);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      clearTimeout(timer);
      socket?.off('conversation:updated', onEvent);
      socket?.off('connect', refresh);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [conversationId]);
}
