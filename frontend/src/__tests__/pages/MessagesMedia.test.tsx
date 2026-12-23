import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '../../components/ui-v2';
import { Messages } from '../../pages/Messages';
import { ReplyBox } from '../../pages/messages/ReplyBox';
import { clearMediaCache, loadMedia, MEDIA_CACHE_MAX_BYTES, peekMedia, retainMedia, seedMedia } from '../../pages/messages/mediaCache';
import { conversation, message, thread } from '../fixtures/messages';
import type { ThreadMessage } from '../../pages/messages/types';

const svc = vi.hoisted(() => ({
  listConversations: vi.fn(), getThread: vi.fn(), reply: vi.fn(), replyFile: vi.fn(), getMedia: vi.fn(), update: vi.fn(),
  approvedTemplates: vi.fn(), assignees: vi.fn(),
}));
vi.mock('../../services/messages.service', () => ({ messagesService: svc }));

// A socket that records its listeners, so a test can send the server's events
const live = vi.hoisted(() => {
  const listeners = new Map<string, Set<(e?: unknown) => void>>();
  return {
    listeners,
    socket: {
      on: (name: string, fn: (e?: unknown) => void) => { (listeners.get(name) ?? listeners.set(name, new Set()).get(name)!).add(fn); },
      off: (name: string, fn: (e?: unknown) => void) => { listeners.get(name)?.delete(fn); },
    },
    emit: (name: string, payload?: unknown) => listeners.get(name)?.forEach((fn) => fn(payload)),
  };
});
vi.mock('../../services/socket', () => ({ getSocket: () => live.socket, connectSocket: vi.fn(), disconnectSocket: vi.fn() }));

vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({ user: { id: 5, role: 'admin' }, isManager: true, can: (r: string) => r === 'messages' }),
}));

/** Every watched box is on screen at once. */
class OnScreen {
  constructor(private callback: (entries: Array<{ isIntersecting: boolean }>) => void) {}
  observe() { this.callback([{ isIntersecting: true }]); }
  disconnect() {}
  unobserve() {}
  takeRecords() { return []; }
}
const realObserver = global.IntersectionObserver;

const refused = (status: number, code?: string, msg?: string) => ({ response: { status, data: { code, message: msg } } });
const photoMessage = (over: Partial<ThreadMessage> = {}) => message({ id: 1, direction: 'inbound', status: 'delivered', messageBody: '', media: { kind: 'image', available: true }, ...over });
const show = (messages: ThreadMessage[], over = {}) => svc.getThread.mockResolvedValue(thread(messages, over));
const jpeg = (size = 3) => new File([new Uint8Array(size)], 'receipt.jpg', { type: 'image/jpeg' });

const openFirst = async () => {
  const user = userEvent.setup();
  render(
    <ToastProvider>
      <MemoryRouter initialEntries={['/messages?tab=conversations']}>
        <Routes><Route path="/messages" element={<Messages />} /></Routes>
      </MemoryRouter>
    </ToastProvider>,
  );
  await user.click(await screen.findByRole('button', { name: /Ama Mensah/ }));
  await screen.findByLabelText('Conversation messages');
  return user;
};

/** Longer than the wait that joins several events into one reload. */
const settle = () => act(() => new Promise((r) => setTimeout(r, 600)));

beforeEach(() => {
  vi.clearAllMocks();
  clearMediaCache();
  live.listeners.clear();
  global.IntersectionObserver = OnScreen as unknown as typeof IntersectionObserver;
  URL.createObjectURL = vi.fn(() => 'blob:photo');
  URL.revokeObjectURL = vi.fn();
  svc.listConversations.mockResolvedValue({ items: [conversation()], nextCursor: null });
  svc.getMedia.mockResolvedValue(new Blob(['x']));
  svc.replyFile.mockResolvedValue(undefined);
  svc.assignees.mockResolvedValue([]);
  svc.approvedTemplates.mockResolvedValue([]);
  show([photoMessage()]);
});
afterEach(() => { global.IntersectionObserver = realObserver; });

describe('a photo or sticker in the thread', () => {
  it('shows the picture with its caption, opens it larger', async () => {
    show([photoMessage({ messageBody: 'Here is my receipt' })]);
    const user = await openFirst();
    await user.click(await screen.findByRole('button', { name: 'Open the photo' }));
    expect(svc.getMedia).toHaveBeenCalledWith(1, 1);
    expect(screen.getByText('Here is my receipt')).toBeInTheDocument();
    const large = screen.getByRole('dialog', { name: 'Here is my receipt' });
    await user.keyboard('{Escape}');
    expect(large).not.toBeInTheDocument();
  });

  it('asks for nothing before the bubble is on screen', async () => {
    global.IntersectionObserver = realObserver;
    await openFirst();
    await waitFor(() => expect(document.querySelector('.media .skel')).not.toBeNull());
    expect(svc.getMedia).not.toHaveBeenCalled();
  });

  it.each([
    ['inbound', 'image', 'Photo no longer available'],
    ['inbound', 'sticker', 'Sticker no longer available'],
    ['outbound', 'image', 'Photo sent'],
  ] as const)('410 on an %s %s says "%s", with no retry', async (direction, kind, text) => {
    svc.getMedia.mockRejectedValue(refused(410, 'MEDIA_GONE'));
    show([photoMessage({ direction, media: { kind, available: true } })]);
    await openFirst();
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it.each([404, 502])('%i says it could not load, and Try again loads it', async (status) => {
    svc.getMedia.mockRejectedValueOnce(refused(status));
    const user = await openFirst();
    expect(await screen.findByText('Could not load the photo')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('button', { name: 'Open the photo' })).toBeInTheDocument();
  });

  it('a photo still sending with no file shows Sending and no note; a failed one says to attach it again', async () => {
    const none = { kind: 'image' as const, available: false };
    show([photoMessage({ direction: 'outbound', status: 'pending', media: none, messageBody: 'On its way' })]);
    await openFirst();
    expect(await screen.findByText('On its way')).toBeInTheDocument();
    expect(screen.queryByText(/was not sent/)).not.toBeInTheDocument();
    show([photoMessage({ direction: 'outbound', status: 'failed', media: none, errorMessage: 'The upload failed' })]);
    act(() => live.emit('conversation:updated', { conversationId: 1 }));
    expect(await screen.findByText('The photo was not sent. Attach it again.')).toBeInTheDocument();
    expect(screen.getByText('The upload failed')).toBeInTheDocument();
    expect(svc.getMedia).not.toHaveBeenCalled();
  });

  it('shows the reaction chip, and "Photo" on the quote line of a reply to it', async () => {
    show([photoMessage({ reaction: { emoji: '🙏' } }), message({ id: 2, direction: 'inbound', messageBody: 'Thank you', inReplyToId: 1, quoted: true })]);
    await openFirst();
    expect(await screen.findByRole('img', { name: 'Reaction 🙏' })).toHaveTextContent('🙏');
    expect(screen.getByText(/Replying to: Photo/)).toBeInTheDocument();
  });
});

describe('sending a photo', () => {
  const pick = async (user: ReturnType<typeof userEvent.setup>, file: File) => {
    await screen.findByRole('button', { name: 'Attach files' });
    await user.upload(screen.getByTestId('file-input'), file);
  };

  it('can be removed again, and is sent with no caption', async () => {
    const user = await openFirst();
    const file = jpeg();
    await pick(user, file);
    await user.click(screen.getByRole('button', { name: 'Remove receipt.jpg' }));
    expect(screen.getByRole('button', { name: 'Send reply' })).toBeDisabled();
    await pick(user, file);
    await user.click(screen.getByRole('button', { name: 'Send reply' }));
    await waitFor(() => expect(svc.replyFile).toHaveBeenCalledWith(1, file, '', undefined));
    expect(await screen.findByText('Reply sent')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Photo to send' })).not.toBeInTheDocument();
    expect(svc.reply).not.toHaveBeenCalled();
  });

  const file = (name: string, type: string, size = 3) => new File([new Uint8Array(size)], name, { type });
  const MB = 1024 * 1024;

  it.each([
    [file('big.jpg', 'image/jpeg', 5 * MB + 1), 'big.jpg is too large. The limit is 5 MB.'],
    [file('big.mp4', 'video/mp4', 16 * MB + 1), 'big.mp4 is too large. The limit is 16 MB.'],
    [file('big.pdf', 'application/pdf', 16 * MB + 1), 'big.pdf is too large. The limit is 16 MB.'],
    [file('a.gif', 'image/gif'), /^a\.gif cannot be sent\./],
  ])('refuses a file that cannot be sent (case %#) and says why', async (bad, text) => {
    const user = userEvent.setup({ applyAccept: false });
    await openFirst();
    await pick(user, bad);
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Files to send' })).not.toBeInTheDocument();
  });

  const many = async (user: ReturnType<typeof userEvent.setup>, files: File[]) => {
    await screen.findByRole('button', { name: 'Attach files' });
    await user.upload(screen.getByTestId('file-input'), files);
  };
  const photo = file('a.jpg', 'image/jpeg');
  const video = file('b.mp4', 'video/mp4');
  const doc = file('c.pdf', 'application/pdf');

  it('keeps the first 10 files and names the rest', async () => {
    const user = await openFirst();
    await many(user, Array.from({ length: 11 }, (_, i) => file(`p${i}.jpg`, 'image/jpeg')));
    expect(await screen.findByText('You can send 10 files at a time. Not added: p10.jpg.')).toBeInTheDocument();
    expect(within(screen.getByRole('list', { name: 'Files to send' })).getAllByRole('listitem')).toHaveLength(10);
  });

  it('sends one request per file in order, with the caption on the first and one albumId on photos and videos only', async () => {
    const user = await openFirst();
    await many(user, [photo, doc, video]);
    await user.type(screen.getByLabelText('Reply'), 'Your order');
    await user.click(screen.getByRole('button', { name: 'Send reply' }));
    expect(await screen.findByText('Reply sent')).toBeInTheDocument();
    const album = svc.replyFile.mock.calls[0][3];
    expect(album).toMatch(/^[A-Za-z0-9-]{1,64}$/);
    expect(svc.replyFile.mock.calls).toEqual([[1, photo, 'Your order', album], [1, doc, '', undefined], [1, video, '', album]]);
    expect(screen.queryByRole('list', { name: 'Files to send' })).not.toBeInTheDocument();
  });

  it('stops at the first failure, keeps the files not sent and reads the thread again', async () => {
    svc.replyFile.mockResolvedValueOnce(undefined).mockRejectedValueOnce(refused(413, 'FILE_TOO_LARGE', 'WhatsApp refused this video'));
    const user = await openFirst();
    await many(user, [photo, video, doc]);
    await user.type(screen.getByLabelText('Reply'), 'Your order');
    const reads = svc.getThread.mock.calls.length;
    await user.click(screen.getByRole('button', { name: 'Send reply' }));
    expect(await screen.findByText('WhatsApp refused this video')).toBeInTheDocument();
    expect(svc.replyFile).toHaveBeenCalledTimes(2);
    const left = within(screen.getByRole('list', { name: 'Files to send' })).getAllByRole('listitem');
    expect(left.map((li) => li.textContent)).toEqual(['b.mp4', 'c.pdf']);
    expect(screen.getByLabelText('Reply')).toHaveValue('');
    await waitFor(() => expect(svc.getThread.mock.calls.length).toBeGreaterThan(reads));
  });

  it.each([
    ['PHOTO_NOT_SENT', refused(422, 'PHOTO_NOT_SENT', 'The number is not on WhatsApp'), 'The number is not on WhatsApp'],
    ['a browser timeout', { code: 'ECONNABORTED' }, 'Check the conversation before you send the photo again.'],
  ])('%s reads the thread again and says why', async (_name, error, text) => {
    svc.replyFile.mockRejectedValue(error);
    const user = await openFirst();
    await pick(user, jpeg());
    const reads = svc.getThread.mock.calls.length;
    await user.click(screen.getByRole('button', { name: 'Send reply' }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    await waitFor(() => expect(svc.getThread.mock.calls.length).toBeGreaterThan(reads));
  });

  describe('while the files are on their way', () => {
    const three = () => [file('a.jpg', 'image/jpeg'), file('b.jpg', 'image/jpeg'), file('c.jpg', 'image/jpeg')];
    const held = () => {
      const requests: Array<{ resolve: () => void; reject: (e: unknown) => void }> = [];
      svc.replyFile.mockImplementation(() => new Promise<void>((resolve, reject) => { requests.push({ resolve, reject }); }));
      return requests;
    };
    const bubble = () => document.querySelector('.b.pend');
    const send = async () => {
      const user = await openFirst();
      await many(user, three());
      await user.type(screen.getByLabelText('Reply'), 'Your order');
      await user.click(screen.getByRole('button', { name: 'Send reply' }));
    };

    it('shows them in the thread at once, and keeps all of them until the send is over', async () => {
      const requests = held();
      await send();
      expect(bubble()!.querySelectorAll('.tile')).toHaveLength(3);
      expect(bubble()).toHaveTextContent('Sending…');
      expect(bubble()).toHaveTextContent('Your order');
      expect(screen.queryByRole('list', { name: 'Files to send' })).not.toBeInTheDocument();
      expect(screen.getByLabelText('Reply')).toHaveValue('');
      expect(screen.getByLabelText('Reply')).toBeDisabled();
      await act(async () => requests[0].resolve());
      expect(bubble()!.querySelectorAll('.tile')).toHaveLength(3);
      expect(bubble()).toHaveTextContent('Your order');
      await act(async () => requests[1].resolve());
      await act(async () => requests[2].resolve());
      await waitFor(() => expect(bubble()).toBeNull());
    });

    it('drops the bubble when a request fails, and puts the unsent files back in the box', async () => {
      const requests = held();
      await send();
      await act(async () => requests[0].resolve());
      await act(async () => requests[1].reject(refused(413, 'FILE_TOO_LARGE', 'WhatsApp refused this photo')));
      expect(await screen.findByText('WhatsApp refused this photo')).toBeInTheDocument();
      expect(bubble()).toBeNull();
      const left = within(screen.getByRole('list', { name: 'Files to send' })).getAllByRole('listitem');
      expect(left.map((li) => li.textContent)).toEqual(['b.jpg', 'c.jpg']);
    });
  });

  it('has no attach control when the window is closed', async () => {
    show([photoMessage()], { windowOpen: false });
    await openFirst();
    expect(await screen.findByText('The 24 hour window is closed. Send an approved template.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Attach files' })).not.toBeInTheDocument();
  });

  it('has no attach control when the box has its own send (a chat started from an order)', () => {
    render(<ToastProvider><ReplyBox conversationId={0} windowOpen onSent={vi.fn()} send={vi.fn()} /></ToastProvider>);
    expect(screen.getByLabelText('Reply')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Attach files' })).not.toBeInTheDocument();
  });
});

describe('the other kinds in the thread', () => {
  const item = (id: number, over: Partial<ThreadMessage> = {}) => photoMessage({ id, ...over });
  const file = (kind: 'video' | 'audio' | 'document', extra: object = {}, over: Partial<ThreadMessage> = {}) => item(1, { media: { kind, available: true, ...extra }, ...over });

  it('a video is loaded when on screen, and a click plays it with no second request', async () => {
    show([file('video', {}, { messageBody: 'See this' })]);
    const user = await openFirst();
    const play = await screen.findByRole('button', { name: 'Play the video' });
    expect(play.querySelector('video')).toHaveAttribute('src', 'blob:photo#t=0.1');
    await user.click(play);
    expect(within(await screen.findByRole('dialog')).getByLabelText('See this', { selector: 'video' })).toHaveAttribute('src', 'blob:photo');
    expect(svc.getMedia).toHaveBeenCalledTimes(1);
  });

  it('a video is not asked for before it is on screen', async () => {
    global.IntersectionObserver = realObserver;
    show([file('video')]);
    await openFirst();
    await waitFor(() => expect(document.querySelector('.media.video .skel')).not.toBeNull());
    expect(svc.getMedia).not.toHaveBeenCalled();
  });

  it.each([
    [410, 'This video is no longer available', false],
    [502, 'Could not load the video', true],
  ])('a video that answers %i says so', async (status, text, retry) => {
    svc.getMedia.mockRejectedValue(refused(status));
    show([file('video')]);
    await openFirst();
    expect(await screen.findByText(text)).toBeInTheDocument();
    expect(!!screen.queryByRole('button', { name: 'Try again' })).toBe(retry);
  });

  it.each([['image', 'img'], ['video', 'video']] as const)('a reply to a %s shows it small, with one request', async (kind, tag) => {
    show([item(1, { media: { kind, available: true } }), message({ id: 2, direction: 'inbound', messageBody: 'This one', inReplyToId: 1, quoted: true })]);
    await openFirst();
    await waitFor(() => expect(document.querySelector(`.quote ${tag}`)).not.toBeNull());
    expect(svc.getMedia).toHaveBeenCalledTimes(1);
  });

  it('a reply to a text, or to a photo that will not load, shows the words only', async () => {
    svc.getMedia.mockRejectedValue(refused(502));
    show([
      message({ id: 1, direction: 'inbound', messageBody: 'First' }),
      item(2),
      message({ id: 3, direction: 'inbound', messageBody: 'A', inReplyToId: 1, quoted: true }),
      message({ id: 4, direction: 'inbound', messageBody: 'B', inReplyToId: 2, quoted: true }),
    ]);
    await openFirst();
    expect(await screen.findByText('Could not load the photo')).toBeInTheDocument();
    expect(screen.getByText(/Replying to: First/)).toBeInTheDocument();
    expect(screen.getByText(/Replying to: Photo/)).toBeInTheDocument();
    expect(document.querySelector('.quote img, .quote video')).toBeNull();
  });

  it.each([[true, 'Voice message'], [false, 'Audio']])('audio with voice %s says "%s" and loads on click', async (voice, label) => {
    show([file('audio', { voice })]);
    const user = await openFirst();
    expect(await screen.findByText(label)).toBeInTheDocument();
    expect(svc.getMedia).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: `Play the ${label.toLowerCase()}` }));
    expect(await screen.findByLabelText(label, { selector: 'audio' })).toHaveAttribute('src', 'blob:photo');
  });

  it.each([['invoice.pdf', 'invoice.pdf'], [undefined, 'Document.pdf'], ['invoice.pdf.exe', 'invoice.pdf.exe.pdf'], ['a/b\u202egpj.pdf', 'abgpj.pdf']])('a document named %s is saved as "%s"', async (filename, saved) => {
    const names: string[] = [];
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { names.push(this.download); });
    show([file('document', { filename, mimeType: 'application/pdf' })]);
    const user = await openFirst();
    await user.click(await screen.findByRole('button', { name: 'Download' }));
    await waitFor(() => expect(names).toEqual([saved]));
    click.mockRestore();
  });

  it('shows a location with a map link, and a contact with its numbers', async () => {
    show([
      message({ id: 1, direction: 'inbound', messageBody: '', location: { latitude: 5.6, longitude: -0.2, name: 'Home', address: 'Osu, Accra' } }),
      message({ id: 2, direction: 'inbound', messageBody: '', contacts: [{ name: 'Kofi', phones: ['+233200000000'] }] }),
    ]);
    await openFirst();
    expect(await screen.findByRole('link', { name: 'Open in Google Maps' })).toHaveAttribute('href', 'https://www.google.com/maps?q=5.6,-0.2');
    expect(screen.getByText('Osu, Accra')).toBeInTheDocument();
    expect(screen.getByText('Kofi')).toBeInTheDocument();
    expect(screen.getByText('+233200000000')).toBeInTheDocument();
  });

  const bubbles = () => document.querySelectorAll('.msgs .b');

  it('puts an album in one bubble with its caption and reaction, and shows four tiles until "+N" is clicked', async () => {
    show([1, 2, 3, 4, 5, 6].map((id) => item(id, { albumId: 'a', messageBody: id === 1 ? 'All six' : '', reaction: id === 2 ? { emoji: '🙏' } : null })));
    const user = await openFirst();
    expect(await screen.findAllByRole('button', { name: 'Open the photo' })).toHaveLength(4);
    expect(bubbles()).toHaveLength(1);
    expect(screen.getByText('All six')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Reaction 🙏' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Show 2 more' }));
    expect(await screen.findAllByRole('button', { name: 'Open the photo' })).toHaveLength(6);
  });

  it.each([
    ['another direction', [item(1, { albumId: 'a' }), item(2, { albumId: 'a', direction: 'outbound' })], 2],
    ['a message between', [item(1, { albumId: 'a' }), message({ id: 2 }), item(3, { albumId: 'a' })], 3],
    ['no albumId', [item(1), item(2)], 2],
    ['one item', [item(1, { albumId: 'a' })], 1],
  ])('does not group with %s', async (_name, messages, count) => {
    show(messages);
    await openFirst();
    expect(bubbles()).toHaveLength(count);
    expect(document.querySelector('.album')).toBeNull();
  });

  it('shows the quote line only for a real quote, never on our own message', async () => {
    show([
      file('audio', { voice: true }),
      message({ id: 2, direction: 'inbound', messageBody: 'No quote', inReplyToId: 1 }),
      message({ id: 3, messageBody: 'Ours', inReplyToId: 1, quoted: true }),
    ]);
    await openFirst();
    expect(await screen.findByText('No quote')).toBeInTheDocument();
    expect(screen.queryByText(/Replying to/)).not.toBeInTheDocument();
    show([file('audio', { voice: true }), message({ id: 2, direction: 'inbound', messageBody: 'This one', inReplyToId: 1, quoted: true })]);
    act(() => live.emit('conversation:updated', { conversationId: 1 }));
    expect(await screen.findByText(/Replying to: Voice message/)).toBeInTheDocument();
  });
});

describe('live updates', () => {
  const event = (conversationId: number) => act(() => live.emit('conversation:updated', { conversationId }));

  it('reads the thread again for its own conversation only; the list for any; two events make one read', async () => {
    await openFirst();
    await screen.findByRole('button', { name: 'Open the photo' });
    const reads = svc.getThread.mock.calls.length;
    const lists = svc.listConversations.mock.calls.length;
    event(2);
    await settle();
    expect(svc.getThread).toHaveBeenCalledTimes(reads);
    expect(svc.listConversations).toHaveBeenCalledTimes(lists + 1);
    event(1);
    event(1);
    await settle();
    expect(svc.getThread).toHaveBeenCalledTimes(reads + 1);
    expect(svc.listConversations).toHaveBeenCalledTimes(lists + 2);
    // The loaded picture is kept
    expect(svc.getMedia).toHaveBeenCalledTimes(1);
  });

  it('reads again when the socket connects again and when the person returns to the tab', async () => {
    await openFirst();
    const reads = svc.getThread.mock.calls.length;
    act(() => live.emit('connect'));
    await settle();
    expect(svc.getThread).toHaveBeenCalledTimes(reads + 1);
    act(() => { document.dispatchEvent(new Event('visibilitychange')); });
    await settle();
    expect(svc.getThread).toHaveBeenCalledTimes(reads + 2);
  });

  it('keeps the place of a person reading older messages, and follows new ones at the bottom', async () => {
    await openFirst();
    const box = screen.getByLabelText('Conversation messages');
    Object.defineProperty(box, 'scrollHeight', { configurable: true, get: () => 1000 });
    Object.defineProperty(box, 'clientHeight', { configurable: true, get: () => 200 });
    const arrive = async (id: number) => {
      show([photoMessage(), message({ id, messageBody: `New ${id}` })]);
      event(1);
      await screen.findByText(`New ${id}`);
    };
    box.scrollTop = 100;
    fireEvent.scroll(box);
    await arrive(2);
    expect(box.scrollTop).toBe(100);
    box.scrollTop = 800;
    fireEvent.scroll(box);
    await arrive(3);
    expect(box.scrollTop).toBe(1000);
  });

  it('keeps the pages of "Load more" on a live update', async () => {
    const second = conversation({ id: 2, displayName: 'Kofi Boateng' });
    svc.listConversations.mockImplementation((q: { cursor?: string }) => Promise.resolve(q.cursor ? { items: [second], nextCursor: null } : { items: [conversation()], nextCursor: 'next' }));
    const user = await openFirst();
    await user.click(screen.getByRole('button', { name: 'Load more' }));
    await screen.findByRole('button', { name: /Kofi Boateng/ });
    const lists = svc.listConversations.mock.calls.length;
    event(9);
    await settle();
    expect(svc.listConversations).toHaveBeenCalledTimes(lists + 2);
    expect(within(screen.getByRole('tabpanel', { name: 'Conversations' })).getByRole('button', { name: /Kofi Boateng/ })).toBeInTheDocument();
  });
});

describe('the file cache', () => {
  it('makes one request for two askers, and reuses the answer', async () => {
    const [a, b] = await Promise.all([loadMedia(1, 9), loadMedia(1, 9)]);
    expect([a, b, await loadMedia(1, 9)]).toEqual(['blob:photo', 'blob:photo', 'blob:photo']);
    expect(svc.getMedia).toHaveBeenCalledTimes(1);
  });

  it('does not keep a failed request', async () => {
    svc.getMedia.mockRejectedValueOnce(refused(502));
    await expect(loadMedia(1, 9)).rejects.toBeTruthy();
    await expect(loadMedia(1, 9)).resolves.toBe('blob:photo');
    expect(svc.getMedia).toHaveBeenCalledTimes(2);
  });

  it('shows a seeded photo with no request, even before it is on screen', async () => {
    global.IntersectionObserver = realObserver;
    seedMedia(1, 1, jpeg());
    await openFirst();
    expect(await screen.findByRole('button', { name: 'Open the photo' })).toBeInTheDocument();
    expect(svc.getMedia).not.toHaveBeenCalled();
  });

  it('drops the oldest file past the limit, but not one that is shown', () => {
    let n = 0;
    URL.createObjectURL = vi.fn(() => `blob:${++n}`);
    const big = { size: MEDIA_CACHE_MAX_BYTES / 2 } as Blob;
    const release = retainMedia(1, 1);
    seedMedia(1, 1, big);
    seedMedia(1, 2, big);
    seedMedia(1, 3, big);
    expect([peekMedia(1, 1), peekMedia(1, 2), peekMedia(1, 3)]).toEqual(['blob:1', undefined, 'blob:3']);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:2');
    release();
    seedMedia(1, 4, big);
    expect(peekMedia(1, 1)).toBeUndefined();
  });

  it('keeps the photos and videos just sent under the returned ids, not the documents', async () => {
    svc.replyFile.mockResolvedValueOnce(21).mockResolvedValueOnce(22).mockResolvedValueOnce(23);
    const user = userEvent.setup();
    render(<ToastProvider><ReplyBox conversationId={1} windowOpen onSent={vi.fn()} /></ToastProvider>);
    await user.upload(screen.getByTestId('file-input'), [
      jpeg(), new File(['d'], 'c.pdf', { type: 'application/pdf' }), new File(['v'], 'b.mp4', { type: 'video/mp4' }),
    ]);
    await user.click(screen.getByRole('button', { name: 'Send reply' }));
    expect(await screen.findByText('Reply sent')).toBeInTheDocument();
    expect([peekMedia(1, 21), peekMedia(1, 22), peekMedia(1, 23)]).toEqual(['blob:photo', undefined, 'blob:photo']);
  });
});
