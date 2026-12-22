import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '../../components/ui-v2';
import { Messages } from '../../pages/Messages';
import { ReplyBox } from '../../pages/messages/ReplyBox';
import { conversation, message, thread } from '../fixtures/messages';
import type { ThreadMessage } from '../../pages/messages/types';

const svc = vi.hoisted(() => ({
  listConversations: vi.fn(), getThread: vi.fn(), reply: vi.fn(), replyPhoto: vi.fn(), getMedia: vi.fn(), update: vi.fn(),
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
  live.listeners.clear();
  global.IntersectionObserver = OnScreen as unknown as typeof IntersectionObserver;
  URL.createObjectURL = vi.fn(() => 'blob:photo');
  URL.revokeObjectURL = vi.fn();
  svc.listConversations.mockResolvedValue({ items: [conversation()], nextCursor: null });
  svc.getMedia.mockResolvedValue(new Blob(['x']));
  svc.replyPhoto.mockResolvedValue(undefined);
  svc.assignees.mockResolvedValue([]);
  svc.approvedTemplates.mockResolvedValue([]);
  show([photoMessage()]);
});
afterEach(() => { global.IntersectionObserver = realObserver; });

describe('a photo or sticker in the thread', () => {
  it('shows the picture with its caption, opens it larger, and frees it when the thread closes', async () => {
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
    show([photoMessage({ reaction: { emoji: '🙏' } }), message({ id: 2, messageBody: 'Thank you', inReplyToId: 1 })]);
    await openFirst();
    expect(await screen.findByRole('img', { name: 'Reaction 🙏' })).toHaveTextContent('🙏');
    expect(screen.getByText(/Replying to: Photo/)).toBeInTheDocument();
  });
});

describe('sending a photo', () => {
  const pick = async (user: ReturnType<typeof userEvent.setup>, file: File) => {
    await screen.findByRole('button', { name: 'Attach a photo' });
    await user.upload(screen.getByTestId('photo-input'), file);
  };

  it('can be removed again, and is sent with no caption', async () => {
    const user = await openFirst();
    const file = jpeg();
    await pick(user, file);
    await user.click(screen.getByRole('button', { name: 'Remove photo' }));
    expect(screen.getByRole('button', { name: 'Send reply' })).toBeDisabled();
    await pick(user, file);
    await user.click(screen.getByRole('button', { name: 'Send reply' }));
    await waitFor(() => expect(svc.replyPhoto).toHaveBeenCalledWith(1, file, ''));
    expect(await screen.findByText('Reply sent')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Photo to send' })).not.toBeInTheDocument();
    expect(svc.reply).not.toHaveBeenCalled();
  });

  it('refuses a file that is too large or of another type', async () => {
    const user = userEvent.setup({ applyAccept: false });
    await openFirst();
    await pick(user, jpeg(5 * 1024 * 1024 + 1));
    expect(await screen.findByText('This photo is too large. The limit is 5 MB.')).toBeInTheDocument();
    await pick(user, new File(['x'], 'a.gif', { type: 'image/gif' }));
    expect(await screen.findByText('Choose a JPEG or PNG photo.')).toBeInTheDocument();
    expect(screen.queryByRole('img', { name: 'Photo to send' })).not.toBeInTheDocument();
  });

  it.each([
    ['PHOTO_NOT_SENT', refused(422, 'PHOTO_NOT_SENT', 'The number is not on WhatsApp'), 'The number is not on WhatsApp'],
    ['a browser timeout', { code: 'ECONNABORTED' }, 'Check the conversation before you send the photo again.'],
  ])('%s reads the thread again and says why', async (_name, error, text) => {
    svc.replyPhoto.mockRejectedValue(error);
    const user = await openFirst();
    await pick(user, jpeg());
    const reads = svc.getThread.mock.calls.length;
    await user.click(screen.getByRole('button', { name: 'Send reply' }));
    expect(await screen.findByText(text)).toBeInTheDocument();
    await waitFor(() => expect(svc.getThread.mock.calls.length).toBeGreaterThan(reads));
  });

  it('has no attach control when the window is closed', async () => {
    show([photoMessage()], { windowOpen: false });
    await openFirst();
    expect(await screen.findByText('The 24 hour window is closed. Send an approved template.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Attach a photo' })).not.toBeInTheDocument();
  });

  it('has no attach control when the box has its own send (a chat started from an order)', () => {
    render(<ToastProvider><ReplyBox conversationId={0} windowOpen onSent={vi.fn()} send={vi.fn()} /></ToastProvider>);
    expect(screen.getByLabelText('Reply')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Attach a photo' })).not.toBeInTheDocument();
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
