import { useEffect, useRef, useState } from 'react';
import { ImageOff, X } from 'lucide-react';
import { Button, Skeleton } from '../../components/ui-v2';
import { Portal } from '../../components/ui-v2/Portal';
import { useLayer } from '../../components/ui-v2/useLayer';
import { messagesService } from '../../services/messages.service';

interface Props {
  conversationId: number;
  messageId: number;
  kind: 'image' | 'sticker';
  outbound: boolean;
  caption: string;
}

type State = { kind: 'loading' | 'gone' | 'failed' } | { kind: 'ready'; url: string };

/** The larger view of a photo or video. Its own layer: the dialog of ui-v2 would open behind the rep chat panel. */
export function Viewer({ url, alt, video, onClose }: { url: string; alt: string; video?: boolean; onClose: () => void }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayer(true, ref, onClose);
  return (
    <Portal>
      <div
        ref={ref} className="mlight" role="dialog" aria-modal="true" aria-label={alt} onClick={onClose}
        // Escape closes the picture only, not the chat panel under it
        onKeyDown={(e) => { if (e.key === 'Escape') { e.nativeEvent.stopPropagation(); onClose(); } }}
      >
        <Button size="icon-sm" aria-label="Close" onClick={onClose}><X /></Button>
        {video
          // A click on the player works the player; it does not close the view
          ? <video src={url} controls autoPlay playsInline aria-label={alt} onClick={(e) => e.stopPropagation()} />
          : <img src={url} alt={alt} />}
      </div>
    </Portal>
  );
}

/**
 * The photo or sticker of one message. It is asked for only when it is on screen, and the box keeps one size from the
 * start, so the list does not jump. The picture stays loaded while its bubble is there (the open thread).
 */
export function MediaImage({ conversationId, messageId, kind, outbound, caption }: Props) {
  const box = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [large, setLarge] = useState(false);
  const noun = kind === 'sticker' ? 'sticker' : 'photo';
  const label = kind === 'sticker' ? 'Sticker' : 'Photo';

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
    let live = true;
    let url = '';
    setState({ kind: 'loading' });
    messagesService.getMedia(conversationId, messageId).then(
      (blob) => {
        if (!live) return;
        url = URL.createObjectURL(blob);
        setState({ kind: 'ready', url });
      },
      (err) => { if (live) setState({ kind: err?.response?.status === 410 ? 'gone' : 'failed' }); },
    );
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [visible, attempt, conversationId, messageId]);

  return (
    <div ref={box} className={`media ${kind}`}>
      {state.kind === 'loading' && <Skeleton height="100%" />}
      {state.kind === 'ready' && (
        <button type="button" aria-label={`Open the ${noun}`} onClick={() => setLarge(true)}>
          <img src={state.url} alt={caption || label} />
        </button>
      )}
      {state.kind === 'gone' && (
        <span className="mnote"><ImageOff />{outbound ? `${label} sent` : `${label} no longer available`}</span>
      )}
      {state.kind === 'failed' && (
        <span className="mnote">
          <ImageOff />Could not load the {noun}
          <Button size="mini" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
        </span>
      )}
      {large && state.kind === 'ready' && <Viewer url={state.url} alt={caption || label} onClose={() => setLarge(false)} />}
    </div>
  );
}
