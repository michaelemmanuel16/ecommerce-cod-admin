import { useEffect, useRef, useState } from 'react';
import { Download, FileText, ImageOff, Mic, Play } from 'lucide-react';
import { Button } from '../../components/ui-v2';
import { messagesService } from '../../services/messages.service';
import { Viewer } from './MediaImage';

interface Props {
  conversationId: number;
  messageId: number;
}

type State = { kind: 'idle' | 'loading' | 'gone' | 'failed' } | { kind: 'ready'; url: string };

/** A video, audio or document: asked for only when the person clicks, then kept while its bubble is there. */
function useFileOnClick({ conversationId, messageId }: Props) {
  const [state, setState] = useState<State>({ kind: 'idle' });
  const url = useRef('');
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => { live.current = false; if (url.current) URL.revokeObjectURL(url.current); };
  }, []);

  /** Resolves to the file's object URL, or '' when it did not load. */
  const load = async (): Promise<string> => {
    setState({ kind: 'loading' });
    try {
      const blob = await messagesService.getMedia(conversationId, messageId);
      if (!live.current) return '';
      url.current = URL.createObjectURL(blob);
      setState({ kind: 'ready', url: url.current });
      return url.current;
    } catch (err) {
      if (live.current) setState({ kind: (err as { response?: { status?: number } })?.response?.status === 410 ? 'gone' : 'failed' });
      return '';
    }
  };

  return { state, load };
}

export function VideoTile({ caption, ...at }: Props & { caption: string }) {
  const { state, load } = useFileOnClick(at);
  const [open, setOpen] = useState(false);
  const play = async () => {
    if (state.kind === 'ready' || await load()) setOpen(true);
  };
  return (
    <div className="media video">
      {(state.kind === 'idle' || state.kind === 'ready') && (
        <button type="button" className="play" aria-label="Play the video" onClick={() => void play()}><Play /></button>
      )}
      {state.kind === 'loading' && <span className="mnote" role="status">Loading…</span>}
      {state.kind === 'gone' && <span className="mnote"><ImageOff />This video is no longer available</span>}
      {state.kind === 'failed' && (
        <span className="mnote"><ImageOff />Could not load the video<Button size="mini" onClick={() => void play()}>Try again</Button></span>
      )}
      {open && state.kind === 'ready' && <Viewer video url={state.url} alt={caption || 'Video'} onClose={() => setOpen(false)} />}
    </div>
  );
}

export function AudioRow({ voice, ...at }: Props & { voice: boolean }) {
  const { state, load } = useFileOnClick(at);
  const label = voice ? 'Voice message' : 'Audio';
  return (
    <div className="mfile">
      <Mic />
      <b>{label}</b>
      {state.kind === 'idle' && <button type="button" aria-label={`Play the ${label.toLowerCase()}`} onClick={() => void load()}><Play />Play</button>}
      {state.kind === 'loading' && <span role="status">Loading…</span>}
      {state.kind === 'ready' && <audio src={state.url} controls autoPlay aria-label={label} />}
      {state.kind === 'gone' && <span>This audio is no longer available</span>}
      {state.kind === 'failed' && <><span>Could not load the audio</span><button type="button" onClick={() => void load()}>Try again</button></>}
    </div>
  );
}

/** Hands a loaded file to the browser to save under its own name. */
function save(url: string, filename: string) {
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
}

const DOC_EXT: Record<string, string> = {
  'application/pdf': 'pdf', 'text/plain': 'txt', 'image/jpeg': 'jpg', 'image/png': 'png', 'application/msword': 'doc', 'application/vnd.ms-excel': 'xls', 'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
};

/** The customer chose the file name: remove hidden and path characters, and make the ending match the real type. */
function safeFileName(filename: string | undefined, mimeType = ''): string {
  // eslint-disable-next-line no-control-regex
  const clean = (filename ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069/\\]/g, '').trim().slice(0, 120);
  const ext = DOC_EXT[mimeType.split(';')[0].trim().toLowerCase()];
  if (!ext) return 'Document';
  if (!clean) return `Document.${ext}`;
  return clean.toLowerCase().endsWith(`.${ext}`) ? clean : `${clean}.${ext}`;
}

export function DocumentCard({ filename, mimeType, ...at }: Props & { filename?: string; mimeType?: string }) {
  const { state, load } = useFileOnClick(at);
  const name = safeFileName(filename, mimeType);
  const download = async () => {
    const url = state.kind === 'ready' ? state.url : await load();
    if (url) save(url, name);
  };
  return (
    <div className="mfile">
      <FileText />
      <b>{name}</b>
      {state.kind === 'gone' ? <span>This document is no longer available</span> : (
        <>
          {state.kind === 'failed' && <span>Could not load the document</span>}
          <button type="button" disabled={state.kind === 'loading'} onClick={() => void download()}>
            <Download />{state.kind === 'loading' ? 'Loading…' : state.kind === 'failed' ? 'Try again' : 'Download'}
          </button>
        </>
      )}
    </div>
  );
}
