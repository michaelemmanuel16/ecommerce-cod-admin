import { useEffect, useRef, useState } from 'react';
import { FileText, Film, Paperclip, Send, X } from 'lucide-react';
import { Button, Select, useToast } from '../../components/ui-v2';
import { messagesService } from '../../services/messages.service';
import { apiMessage } from '../orders/importText';
import { seedMedia } from './mediaCache';
import type { ReplyTemplate } from './types';

const PHOTO_TYPES = ['image/jpeg', 'image/png'];
const VIDEO_TYPE = 'video/mp4';
// By extension: a browser may give a file no type at all
const DOCUMENT_TYPES: Record<string, string> = {
  pdf: 'application/pdf',
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  txt: 'text/plain',
};
const ACCEPT = [...PHOTO_TYPES, VIDEO_TYPE, ...Object.values(DOCUMENT_TYPES), ...Object.keys(DOCUMENT_TYPES).map((e) => `.${e}`)].join(',');
const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
const FILE_MAX_BYTES = 16 * 1024 * 1024;
const FILES_MAX = 10;
const CAPTION_MAX = 1024;

type FileKind = 'photo' | 'video' | 'file';

const kindOf = (file: File): FileKind | null => {
  if (PHOTO_TYPES.includes(file.type)) return 'photo';
  if (file.type === VIDEO_TYPE) return 'video';
  const ext = file.name.split('.').pop()?.toLowerCase() ?? '';
  return Object.values(DOCUMENT_TYPES).includes(file.type) || (!file.type && ext in DOCUMENT_TYPES) ? 'file' : null;
};

/** Why a file cannot be sent, or '' when it can. */
const refusal = (file: File): string => {
  const kind = kindOf(file);
  if (!kind) return `${file.name} cannot be sent. Choose JPEG or PNG photos, MP4 videos, or PDF, Word, Excel, PowerPoint or text files.`;
  if (file.size <= (kind === 'photo' ? PHOTO_MAX_BYTES : FILE_MAX_BYTES)) return '';
  return `${file.name} is too large. The limit is ${kind === 'photo' ? 5 : 16} MB.`;
};

/** One chosen file, before it is sent. */
function Chip({ file, disabled, onRemove }: { file: File; disabled: boolean; onRemove: () => void }) {
  const kind = kindOf(file);
  const [preview, setPreview] = useState('');
  useEffect(() => {
    if (kind !== 'photo') return;
    const url = URL.createObjectURL(file);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [file, kind]);
  return (
    <li className="attached">
      {kind === 'photo' ? <img src={preview} alt="Photo to send" /> : <i>{kind === 'video' ? <Film /> : <FileText />}</i>}
      <span>{file.name}</span>
      <Button size="icon-sm" aria-label={`Remove ${file.name}`} disabled={disabled} onClick={onRemove}><X /></Button>
    </li>
  );
}

interface Props {
  conversationId: number;
  windowOpen: boolean;
  onSent: () => void;
  /** A file send that did not succeed may have left a row, or even arrived: the thread is read again. */
  onUnsure?: () => void;
  /** Sends the message. Left out: a reply to `conversationId`. The rep app passes one that starts a thread from an order. */
  /** Set: the box is shown disabled with this hint (the rep app, WhatsApp not connected). */
  disabledHint?: string;
  send?: (payload: { body: string } | { templateId: number; variables: string[] }) => Promise<void>;
  /**
   * The files of a send, so the thread can show them at once. `sent` holds the messages made so far, and
   * `over` says that every file went out. null: the send stopped, and the thread shows what it has.
   */
  onPending?: (pending: { files: File[]; text: string; sent: number[]; over?: boolean } | null) => void;
}

/**
 * The reply box of a WhatsApp thread. With the 24 hour window open it sends free text; once it is closed the API
 * allows only an approved template, so the box says so and offers those (F-454).
 */
export function ReplyBox({ conversationId, windowOpen, onSent, onUnsure, send: sendFn, disabledHint, onPending }: Props) {
  const say = useToast();
  const [text, setText] = useState('');
  const [templates, setTemplates] = useState<ReplyTemplate[] | null>(null);
  const [templateId, setTemplateId] = useState('');
  const [values, setValues] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [files, setFiles] = useState<File[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  // The conversation on screen: a send that ends after the person moved on must not fill the next one's box
  const shown = useRef(conversationId);
  shown.current = conversationId;

  useEffect(() => { setText(''); setTemplateId(''); setValues([]); setFiles([]); }, [conversationId]);

  const attach = (picked: File[]) => {
    const good = picked.filter((f) => !refusal(f));
    const room = FILES_MAX - files.length;
    const problems = picked.map(refusal).filter(Boolean);
    if (good.length > room) problems.push(`You can send ${FILES_MAX} files at a time. Not added: ${good.slice(room).map((f) => f.name).join(', ')}.`);
    if (problems.length) say(problems.join(' '));
    setFiles([...files, ...good.slice(0, room)]);
  };

  /** One request for each file, in order. The first failure stops; the files not sent stay in the box. */
  const sendFiles = async () => {
    setSending(true);
    const to = conversationId;
    const queue = files;
    const album = queue.filter((f) => kindOf(f) !== 'file').length > 1 ? crypto.randomUUID() : undefined;
    let done = 0;
    const caption = text.trim();
    const sent: number[] = [];
    let over = false;
    if (shown.current === to) onPending?.({ files: queue, text: caption, sent });
    try {
      for (const file of queue) {
        const id = await messagesService.replyFile(to, file, done === 0 ? text.trim() : '', kindOf(file) === 'file' ? undefined : album);
        done += 1;
        if (id) sent.push(id);
        // The thread shows a sent photo or video from this copy, with no fetch from Meta
        if (id && kindOf(file) !== 'file') seedMedia(to, id, file);
        if (shown.current !== to) continue;
        // The caption went with the first file
        if (done === 1) setText('');
        setFiles(queue.slice(done));
        onPending?.({ files: queue, text: caption, sent: [...sent] });
      }
      say('Reply sent');
      // The rep opened another conversation during the send: do not mark that one as answered
      if (shown.current === to) {
        // The thread keeps the files on screen until it has the real messages
        over = true;
        onPending?.({ files: queue, text: caption, sent: [...sent], over });
        onSent();
      }
    } catch (err) {
      const e = err as { code?: string; response?: { status?: number; data?: { code?: string } } };
      const noun = kindOf(queue[done]) ?? 'file';
      // No answer in time (browser, server or proxy): the file may still go out
      const unsure = e.code === 'ECONNABORTED' || e.code === 'ETIMEDOUT' || e.response?.status === 408 || e.response?.status === 504;
      say(unsure ? `Check the conversation before you send the ${noun} again.` : await apiMessage(err, `The ${noun} was not sent`));
      if (shown.current !== to) return;
      if (done > 0) onSent();
      else if (unsure || e.response?.data?.code === 'PHOTO_NOT_SENT') onUnsure?.();
    } finally {
      setSending(false);
      if (!over) onPending?.(null);
    }
  };

  useEffect(() => {
    if (windowOpen) return;
    let live = true;
    messagesService.approvedTemplates().then((t) => { if (live) setTemplates(t); }, () => { if (live) setTemplates([]); });
    return () => { live = false; };
  }, [windowOpen, conversationId]);

  const template = templates?.find((t) => String(t.id) === templateId) ?? null;
  const pick = (id: string) => {
    setTemplateId(id);
    const t = templates?.find((x) => String(x.id) === id);
    setValues(t ? t.variables.map(() => '') : []);
  };

  const send = async () => {
    setSending(true);
    try {
      const payload = windowOpen ? { body: text.trim() } : { templateId: template!.id, variables: values.map((v) => v.trim()) };
      await (sendFn ? sendFn(payload) : messagesService.reply(conversationId, payload));
      say('Reply sent');
      setText('');
      setTemplateId('');
      setValues([]);
      onSent();
    } catch (err) {
      say(await apiMessage(err, 'The reply was not sent'));
    } finally {
      setSending(false);
    }
  };

  if (disabledHint) {
    return (
      <div className="compose" aria-disabled="true">
        <div className="row">
          <textarea className="msgin" aria-label="Reply" rows={2} placeholder="Write a reply" disabled />
          <button type="button" className="send" aria-label="Send reply" disabled><Send /></button>
        </div>
        <p className="hint" role="status">{disabledHint}</p>
      </div>
    );
  }

  if (windowOpen) {
    // A custom send starts a chat from an order: it takes text or a template only
    const canAttach = !sendFn;
    const attached = files.length > 0;
    const tooLong = attached && text.trim().length > CAPTION_MAX;
    const ready = (attached || text.trim().length > 0) && !tooLong && !sending;
    // Files on their way show in the thread, so the box does not show them a second time
    const onTheWay = sending && attached;
    return (
      <form className="compose" onSubmit={(e) => { e.preventDefault(); if (ready) void (attached ? sendFiles() : send()); }}>
        {attached && !onTheWay && (
          <ul className="chips" aria-label="Files to send">
            {files.map((f, i) => <Chip key={`${f.name}-${f.size}-${f.lastModified}-${i}`} file={f} disabled={sending} onRemove={() => setFiles(files.filter((x) => x !== f))} />)}
          </ul>
        )}
        {tooLong && <p className="winclosed" role="status">A caption can have {CAPTION_MAX} characters at most.</p>}
        <div className="row">
          {canAttach && (
            <>
              <input
                ref={picker} type="file" multiple accept={ACCEPT} data-testid="file-input" hidden
                // Emptied after each pick, so the same file can be picked again after it was removed
                onChange={(e) => { attach(Array.from(e.target.files ?? [])); e.target.value = ''; }}
              />
              <button type="button" className="attach" aria-label="Attach files" disabled={sending} onClick={() => picker.current?.click()}><Paperclip /></button>
            </>
          )}
          <textarea className="msgin" aria-label="Reply" rows={2} maxLength={attached ? CAPTION_MAX : 4096} placeholder={attached && !onTheWay ? 'Add a caption' : 'Write a reply'} value={onTheWay ? '' : text} disabled={onTheWay} onChange={(e) => setText(e.target.value)} />
          <button type="submit" className="send" aria-label="Send reply" disabled={!ready}><Send /></button>
        </div>
      </form>
    );
  }

  const filled = !!template && values.every((v) => v.trim().length > 0);
  return (
    <div className="compose">
      <p className="winclosed" role="status">The 24 hour window is closed. Send an approved template.</p>
      {templates === null ? null : templates.length === 0 ? (
        <p className="hint">No approved WhatsApp template yet. Approve one in Meta, then sync templates.</p>
      ) : (
        <>
          <Select label="Template" compact value={templateId} onChange={(e) => pick(e.target.value)}>
            <option value="">Pick an approved template</option>
            {templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </Select>
          {template && (
            <>
              <p className="tplbody">{template.body}</p>
              {template.variables.map((name, i) => (
                <input
                  key={`${template.id}-${i}`} className="tcell" aria-label={`Value for ${name}`} placeholder={name}
                  value={values[i] ?? ''} onChange={(e) => setValues((v) => v.map((x, j) => (j === i ? e.target.value : x)))}
                />
              ))}
            </>
          )}
          <div className="row end"><Button variant="primary" disabled={!filled || sending} onClick={() => void send()}><Send style={{ width: 15, height: 15 }} />Send template</Button></div>
        </>
      )}
    </div>
  );
}
