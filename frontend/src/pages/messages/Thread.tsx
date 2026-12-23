import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertCircle, Check, CheckCheck, CornerUpLeft, Clock, FileText, MessageCircle, Eye, ImageOff, MapPin, Play, User } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button, EmptyState, Select, Skeleton, Tag, useToast } from '../../components/ui-v2';
import { messagesService } from '../../services/messages.service';
import { apiMessage } from '../orders/importText';
import { formatStamp } from '../../utils/format';
import { CHANNEL_LABEL, STATUS_LABEL, initials, messageLabel } from './format';
import { ReplyBox } from './ReplyBox';
import { FirstFrame, MediaImage } from './MediaImage';
import { loadMedia, peekMedia, retainMedia } from './mediaCache';
import { AudioRow, DocumentCard, VideoTile } from './MediaFiles';
import { useConversationUpdates } from './useConversationUpdates';
import { renderWhatsAppText } from './whatsappText';
import { useLoad } from './useLoad';
import type { Assignee, ConversationRow, MessageStatus, ThreadMessage } from './types';

const STATUS_ICON: Record<MessageStatus, typeof Check> = {
  pending: Clock, sent: Check, delivered: CheckCheck, read: Eye, failed: AlertCircle, replied: CornerUpLeft, skipped: AlertCircle,
};

interface Props {
  row: ConversationRow;
  meId: number | null;
  canWrite: boolean;
  /** A rep may hand a conversation only to themselves, so they get no list of people. */
  canPickPeople: boolean;
  /** The list reloads after a write (reply, assign, done). */
  onChanged: (patch?: Partial<ConversationRow>) => void;
  /** Where "Order #n" under a bubble goes: the order drawer for staff, the call card in the rep app. */
  orderLink?: (orderId: number) => string;
  /** false in the rep app: a rep cannot reassign, so the Assign select is hidden. Default true. */
  canAssign?: boolean;
  /** Set: the reply box is shown disabled with this hint (WhatsApp not connected). */
  replyDisabledHint?: string;
}

/** The photos and videos of one album that follow each other are one group; every other message is a group of one. */
function groupAlbums(messages: ThreadMessage[]): ThreadMessage[][] {
  const tile = (m: ThreadMessage) => m.media?.kind === 'image' || m.media?.kind === 'video';
  const groups: ThreadMessage[][] = [];
  for (const m of messages) {
    const group = groups[groups.length - 1];
    const prev = group?.[group.length - 1];
    if (prev && m.albumId && prev.albumId === m.albumId && prev.direction === m.direction && tile(prev) && tile(m)) group.push(m);
    else groups.push([m]);
  }
  return groups;
}

/** The file of one message, or null when there is none to ask for. */
function MessageFile({ m, conversationId }: { m: ThreadMessage; conversationId: number }) {
  const { media } = m;
  if (!media?.available) return null;
  const at = { conversationId, messageId: m.id };
  if (media.kind === 'video') return <VideoTile {...at} caption={m.messageBody} />;
  if (media.kind === 'audio') return <AudioRow {...at} voice={!!media.voice} />;
  if (media.kind === 'document') return <DocumentCard {...at} filename={media.filename} mimeType={media.mimeType} />;
  return <MediaImage {...at} kind={media.kind} outbound={m.direction === 'outbound'} caption={m.messageBody} />;
}

/** A small picture of a quoted photo, sticker or video. Nothing while it loads or when it cannot. */
function QuoteThumb({ conversationId, messageId, video }: { conversationId: number; messageId: number; video: boolean }) {
  const [url, setUrl] = useState(() => peekMedia(conversationId, messageId) ?? '');
  useEffect(() => {
    let live = true;
    const release = retainMedia(conversationId, messageId);
    loadMedia(conversationId, messageId).then((u) => { if (live) setUrl(u); }, () => {});
    return () => { live = false; release(); };
  }, [conversationId, messageId]);
  if (!url) return null;
  return video ? <FirstFrame url={url} /> : <img src={url} alt="" />;
}

const TILES = 4;

/** The grid of an album. Past four, the last tile says how many more; a click on it shows them all. */
function Album({ items, conversationId }: { items: ThreadMessage[]; conversationId: number }) {
  const [all, setAll] = useState(false);
  const hidden = all ? 0 : items.length - TILES;
  return (
    <div className="album">
      {(hidden > 0 ? items.slice(0, TILES) : items).map((m, i) => (
        <div key={m.id} className="tile">
          {m.media?.available ? <MessageFile m={m} conversationId={conversationId} /> : <div className="media"><span className="mnote"><ImageOff />{messageLabel(m)}</span></div>}
          {hidden > 0 && i === TILES - 1 && <button type="button" className="more" aria-label={`Show ${hidden} more`} onClick={() => setAll(true)}>+{hidden}</button>}
        </div>
      ))}
    </div>
  );
}

/** One bubble: a message, or the items of an album. Time and status are those of the last item. */
function Bubble({ items, conversationId, byId, orderLink }: { items: ThreadMessage[]; conversationId: number; byId: Map<number, ThreadMessage>; orderLink: (orderId: number) => string }) {
  const m = items[items.length - 1];
  const album = items.length > 1;
  const out = m.direction === 'outbound';
  const Icon = STATUS_ICON[m.status];
  const { media, location, contacts } = m;
  // Only a message the customer really quoted shows a quote line
  const asking = out ? undefined : items.find((x) => x.quoted === true && x.inReplyToId && byId.has(x.inReplyToId));
  const quoted = asking ? byId.get(asking.inReplyToId!) : undefined;
  const thumb = quoted?.media?.available && ['image', 'sticker', 'video'].includes(quoted.media.kind) ? quoted : undefined;
  const notSent = out ? items.find((x) => x.media && (x.status === 'failed' || x.status === 'skipped')) : undefined;
  const error = out ? items.find((x) => x.status === 'failed' && x.errorMessage)?.errorMessage : undefined;
  const reaction = [...new Set(items.flatMap((x) => (x.reaction ? [x.reaction.emoji] : [])))].join(' ');
  const orderId = [...items].reverse().find((x) => x.orderId)?.orderId;
  const file = album ? <Album items={items} conversationId={conversationId} /> : media?.available ? <MessageFile m={m} conversationId={conversationId} /> : null;
  const picture = album || (!!media?.available && (media.kind === 'image' || media.kind === 'video'));
  // No file and no caption: the bubble still says what it is
  const text = album ? items.map((x) => x.messageBody).filter(Boolean).join('\n') : m.messageBody || (media && !media.available ? messageLabel(m) : '');
  // A bubble with a file or a card is only as wide as that; a text bubble keeps its width
  const hug = !!(media || location || contacts?.length);
  return (
    <div className={`b ${out ? 'out' : 'in'}${hug ? ' hug' : ''}`}>
      {quoted && (
        <div className="quote">
          <CornerUpLeft />
          {thumb && <QuoteThumb key={thumb.id} conversationId={conversationId} messageId={thumb.id} video={thumb.media!.kind === 'video'} />}
          Replying to: {(quoted.messageBody || messageLabel(quoted)).slice(0, 80)}
        </div>
      )}
      <div className={reaction ? 'bwrap reacted' : 'bwrap'}>
        {media?.kind === 'sticker' && file ? file : (
          <div className={picture ? 'bub pic' : 'bub'}>
            {file}
            {location && (
              <div className="mcard">
                <MapPin />
                <div>
                  {location.name && <b>{location.name}</b>}
                  {location.address && <span>{location.address}</span>}
                  <a href={`https://www.google.com/maps?q=${location.latitude},${location.longitude}`} rel="noreferrer">Open in Google Maps</a>
                </div>
              </div>
            )}
            {contacts?.map((c, i) => (
              <div className="mcard" key={i}>
                <User />
                <div><b>{c.name}</b>{c.phones.map((p) => <span key={p}>{p}</span>)}</div>
              </div>
            ))}
            {text && <div className="cap">{renderWhatsAppText(text)}</div>}
          </div>
        )}
        {reaction && <span className="react" role="img" aria-label={`Reaction ${reaction}`}>{reaction}</span>}
      </div>
      <div className="mst-row">
        <span className="mst-time">{formatStamp(m.createdAt)}</span>
        {out && <span className={`mst ${m.status}`}><Icon />{STATUS_LABEL[m.status]}</span>}
        {orderId && <Link className="lnk" to={orderLink(orderId)}>Order #{orderId}</Link>}
      </div>
      {notSent && <div className="failnote"><AlertCircle />The {messageLabel(notSent).toLowerCase()} was not sent. Attach it again.</div>}
      {error && <div className="failnote"><AlertCircle />{error}</div>}
    </div>
  );
}

interface Pending {
  files: File[];
  text: string;
  /** The messages this send has made so far: hidden until the send is over, so no photo shows two times */
  sent: number[];
  over?: boolean;
}

// Only files the reply box accepted get here: an image is a photo, MP4 is a video, the rest are documents
const isPhoto = (f: File) => f.type.startsWith('image/');
const isVideo = (f: File) => f.type === 'video/mp4';

/** A photo or video still on its way, shown from the copy in this browser. */
function PendingMedia({ file }: { file: File }) {
  const [url, setUrl] = useState('');
  useEffect(() => {
    const made = URL.createObjectURL(file);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [file]);
  return isVideo(file) ? (
    <div className="media video">{url && <span className="play"><FirstFrame url={url} /><Play /></span>}</div>
  ) : (
    <div className="media image">{url && <img src={url} alt="Photo being sent" />}</div>
  );
}

/** The files of a send that is not over, as the bubble they will become. Nothing here can be clicked. */
function PendingBubble({ files, text }: Pick<Pending, 'files' | 'text'>) {
  const media = files.filter((f) => isPhoto(f) || isVideo(f));
  const docs = files.filter((f) => !isPhoto(f) && !isVideo(f));
  const hidden = media.length - TILES;
  const keyOf = (f: File) => `${f.name}-${f.size}-${f.lastModified}-${files.indexOf(f)}`;
  return (
    <div className="b out hug pend">
      <div className="bwrap">
        <div className={media.length ? 'bub pic' : 'bub'}>
          {media.length === 1 && <PendingMedia key={keyOf(media[0])} file={media[0]} />}
          {media.length > 1 && (
            <div className="album">
              {(hidden > 0 ? media.slice(0, TILES) : media).map((f, i) => (
                <div key={keyOf(f)} className="tile">
                  <PendingMedia file={f} />
                  {hidden > 0 && i === TILES - 1 && <span className="more">+{hidden}</span>}
                </div>
              ))}
            </div>
          )}
          {docs.map((f) => <div className="mfile" key={keyOf(f)}><FileText /><b>{f.name}</b></div>)}
          {text && <div className="cap">{renderWhatsAppText(text)}</div>}
        </div>
      </div>
      <div className="mst-row">
        <span className="mst pending" role="status" aria-live="polite"><Clock />Sending…</span>
      </div>
    </div>
  );
}

/** The right pane: header with Assign and Mark done, the messages in order, and the reply box. */
export function Thread({ row, meId, canWrite, canPickPeople, onChanged, orderLink = (id) => `/orders/${id}`, canAssign = true, replyDisabledHint }: Props) {
  const say = useToast();
  const thread = useLoad(() => messagesService.getThread(row.id), String(row.id));
  const people = useLoad(() => messagesService.assignees(), 'people', canWrite && canPickPeople);
  const [saving, setSaving] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const messages = thread.data?.messages;
  // Whether the person is at the newest message; someone reading older ones is not pulled down by a live update
  const atBottom = useRef(true);
  // The files being sent from the reply box, shown after the last message
  const [pending, setPending] = useState<Pending | null>(null);
  // A send goes on after the person opens another conversation: its files must not show there
  const onScreen = useRef(row.id);
  onScreen.current = row.id;
  const showPending = (p: Pending | null) => { if (onScreen.current === row.id) setPending(p); };
  const sending = !!pending;
  useEffect(() => { atBottom.current = true; setPending(null); }, [row.id]);
  // A send that starts takes the person to the bottom, where it shows
  useEffect(() => { if (sending) atBottom.current = true; }, [sending]);
  // Scroll the message box itself: scrollIntoView would scroll the whole page
  useEffect(() => { if (box.current && atBottom.current) box.current.scrollTop = box.current.scrollHeight; }, [messages, pending, row.id]);
  useConversationUpdates(thread.reload, row.id);

  const byId = useMemo(() => new Map((messages ?? []).map((m) => [m.id, m])), [messages]);
  // The send is over and its messages are here: they take the place of the pending bubble in one step
  useEffect(() => { if (pending?.over && pending.sent.every((id) => byId.has(id))) setPending(null); }, [pending, byId]);
  const shownMessages = useMemo(() => (pending ? (messages ?? []).filter((m) => !pending.sent.includes(m.id)) : messages ?? []), [messages, pending]);

  const options = useMemo<Assignee[]>(() => {
    const base: Assignee[] = canPickPeople ? (people.data ?? []) : meId !== null ? [{ id: meId, name: 'Me' }] : [];
    // The person on the conversation may not be in the list (left the store): keep them selectable so the select shows them
    const a = row.assignedTo;
    return a && !base.some((o) => o.id === a.id) ? [...base, { id: a.id, name: a.name ?? 'Unknown' }] : base;
  }, [canPickPeople, people.data, meId, row.assignedTo]);

  const write = async (work: () => Promise<void>, done: string, patch: Partial<ConversationRow>) => {
    setSaving(true);
    try {
      await work();
      say(done);
      onChanged(patch);
      await thread.reload();
    } catch (err) {
      say(await apiMessage(err, 'The change was not saved'));
    } finally {
      setSaving(false);
    }
  };

  const isDone = row.status === 'done';
  return (
    <>
      <div className="thhead">
        <div className="a avatar-dot">{initials(row.displayName)}</div>
        <div>
          <b>{row.displayName}</b>
          <small>{row.phone} · {CHANNEL_LABEL[row.channel]}</small>
        </div>
        <div className="rt">
          {isDone && <Tag tone="n">Done</Tag>}
          {canWrite && (
            <>
              {canAssign && <Select
                compact label="Assign to" value={row.assignedTo ? String(row.assignedTo.id) : ''} disabled={saving}
                onChange={(e) => {
                  const id = e.target.value ? Number(e.target.value) : null;
                  const person = options.find((o) => o.id === id);
                  void write(() => messagesService.update(row.id, { assignedToId: id }), id ? 'Conversation assigned' : 'Conversation unassigned', { assignedTo: id && person ? { id, name: person.name === 'Me' ? 'You' : person.name } : null });
                }}
              >
                <option value="">Unassigned</option>
                {options.map((o) => <option key={o.id} value={o.id}>{o.id === meId && o.name !== 'Me' ? `${o.name} (me)` : o.name}</option>)}
              </Select>}
              <Button disabled={saving} onClick={() => void write(() => messagesService.update(row.id, { status: isDone ? 'open' : 'done' }), isDone ? 'Conversation reopened' : 'Marked as done', { status: isDone ? 'open' : 'done' })}>
                <Check style={{ width: 15, height: 15 }} />{isDone ? 'Reopen' : 'Mark done'}
              </Button>
            </>
          )}
          {!canWrite && row.assignedTo && <Tag tone="n">With {row.assignedTo.name}</Tag>}
        </div>
      </div>

      <div
        className="msgs" ref={box} aria-label="Conversation messages" aria-busy={thread.loading}
        onScroll={(e) => { const el = e.currentTarget; atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}
      >
        {thread.data === null && thread.loading && <Skeleton height={120} />}
        {thread.failed && thread.data === null && (
          <EmptyState icon={<MessageCircle />} title="The messages did not load" action={<Button onClick={() => void thread.reload()}>Try again</Button>} />
        )}
        {messages?.length === 0 && !sending && <EmptyState icon={<MessageCircle />} title="No messages in this conversation" />}
        {groupAlbums(shownMessages).map((items) => <Bubble key={items[0].id} items={items} conversationId={row.id} byId={byId} orderLink={orderLink} />)}
        {pending && <PendingBubble files={pending.files} text={pending.text} />}
      </div>

      {canWrite && row.channel === 'whatsapp' && thread.data && (
        <ReplyBox
          conversationId={row.id} windowOpen={thread.data.conversation.windowOpen} disabledHint={replyDisabledHint}
          onPending={showPending}
          // The reload is also the last moment the pending bubble may stay: it goes even when a message is missing
          onSent={() => { atBottom.current = true; onChanged({ unanswered: false }); void thread.reload().then(() => setPending((p) => (p?.over ? null : p))); }}
          onUnsure={() => { atBottom.current = true; onChanged(); void thread.reload(); }}
        />
      )}
      {canWrite && row.channel !== 'whatsapp' && <p className="compose hint">Only WhatsApp conversations can be answered here.</p>}
    </>
  );
}
