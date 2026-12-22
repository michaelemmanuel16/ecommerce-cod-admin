import { useEffect, useRef, useState } from 'react';
import { Paperclip, Send, X } from 'lucide-react';
import { Button, Select, useToast } from '../../components/ui-v2';
import { messagesService } from '../../services/messages.service';
import { apiMessage } from '../orders/importText';
import type { ReplyTemplate } from './types';

const PHOTO_TYPES = ['image/jpeg', 'image/png'];
const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
const CAPTION_MAX = 1024;
const CHECK_BEFORE_RESEND = 'Check the conversation before you send the photo again.';

interface Props {
  conversationId: number;
  windowOpen: boolean;
  onSent: () => void;
  /** A photo send that did not succeed may have left a row, or even arrived: the thread is read again. */
  onUnsure?: () => void;
  /** Sends the message. Left out: a reply to `conversationId`. The rep app passes one that starts a thread from an order. */
  /** Set: the box is shown disabled with this hint (the rep app, WhatsApp not connected). */
  disabledHint?: string;
  send?: (payload: { body: string } | { templateId: number; variables: string[] }) => Promise<void>;
}

/**
 * The reply box of a WhatsApp thread. With the 24 hour window open it sends free text; once it is closed the API
 * allows only an approved template, so the box says so and offers those (F-454).
 */
export function ReplyBox({ conversationId, windowOpen, onSent, onUnsure, send: sendFn, disabledHint }: Props) {
  const say = useToast();
  const [text, setText] = useState('');
  const [templates, setTemplates] = useState<ReplyTemplate[] | null>(null);
  const [templateId, setTemplateId] = useState('');
  const [values, setValues] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  const [photo, setPhoto] = useState<File | null>(null);
  const [preview, setPreview] = useState('');
  const picker = useRef<HTMLInputElement>(null);

  useEffect(() => { setText(''); setTemplateId(''); setValues([]); setPhoto(null); }, [conversationId]);

  useEffect(() => {
    if (!photo) return;
    const url = URL.createObjectURL(photo);
    setPreview(url);
    return () => URL.revokeObjectURL(url);
  }, [photo]);

  const attach = (file: File | undefined) => {
    if (!file) return;
    if (!PHOTO_TYPES.includes(file.type)) say('Choose a JPEG or PNG photo.');
    else if (file.size > PHOTO_MAX_BYTES) say('This photo is too large. The limit is 5 MB.');
    else setPhoto(file);
  };

  const sendPhoto = async (file: File) => {
    setSending(true);
    try {
      await messagesService.replyPhoto(conversationId, file, text.trim());
      say('Reply sent');
      setText('');
      setPhoto(null);
      onSent();
    } catch (err) {
      const e = err as { code?: string; response?: { status?: number; data?: { code?: string } } };
      // No answer in time (browser, server or proxy): the photo may still go out
      const unsure = e.code === 'ECONNABORTED' || e.code === 'ETIMEDOUT' || e.response?.status === 408 || e.response?.status === 504;
      say(unsure ? CHECK_BEFORE_RESEND : await apiMessage(err, 'The photo was not sent'));
      if (unsure || e.response?.data?.code === 'PHOTO_NOT_SENT') onUnsure?.();
    } finally {
      setSending(false);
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
    const tooLong = !!photo && text.trim().length > CAPTION_MAX;
    const ready = (!!photo || text.trim().length > 0) && !tooLong && !sending;
    return (
      <form className="compose" onSubmit={(e) => { e.preventDefault(); if (ready) void (photo ? sendPhoto(photo) : send()); }}>
        {photo && (
          <div className="attached">
            <img src={preview} alt="Photo to send" />
            <span>{photo.name}</span>
            <Button size="icon-sm" aria-label="Remove photo" disabled={sending} onClick={() => setPhoto(null)}><X /></Button>
          </div>
        )}
        {tooLong && <p className="winclosed" role="status">A photo caption can have {CAPTION_MAX} characters at most.</p>}
        <div className="row">
          {canAttach && (
            <>
              <input
                ref={picker} type="file" accept={PHOTO_TYPES.join(',')} data-testid="photo-input" hidden
                // Emptied after each pick, so the same file can be picked again after it was removed
                onChange={(e) => { attach(e.target.files?.[0]); e.target.value = ''; }}
              />
              <button type="button" className="attach" aria-label="Attach a photo" disabled={sending} onClick={() => picker.current?.click()}><Paperclip /></button>
            </>
          )}
          <textarea className="msgin" aria-label="Reply" rows={2} maxLength={photo ? CAPTION_MAX : 4096} placeholder={photo ? 'Add a caption' : 'Write a reply'} value={text} onChange={(e) => setText(e.target.value)} />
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
