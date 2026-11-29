import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import userEvent from '@testing-library/user-event';
import { ToastProvider } from '../../components/ui-v2';
import { Inbox } from '../../pages/Inbox';
import { inboxService } from '../../services/inbox.service';
import { aiActionsService } from '../../services/aiActions.service';
import { useAuthStore } from '../../stores/authStore';
import { useInboxStore } from '../../stores/inboxStore';
import { getSocket } from '../../services/socket';
import { COUNTS, item } from '../fixtures/inboxItems';

vi.mock('../../services/inbox.service', async (orig) => ({
  ...(await orig<typeof import('../../services/inbox.service')>()),
  inboxService: { list: vi.fn(), counts: vi.fn(), patch: vi.fn(), markAll: vi.fn(), listReminders: vi.fn() },
}));
vi.mock('../../services/aiActions.service', () => ({ aiActionsService: { confirm: vi.fn(), reject: vi.fn(), confirmAll: vi.fn() } }));
vi.mock('../../services/socket', () => ({ getSocket: vi.fn() }));

const inbox = vi.mocked(inboxService);
const ai = vi.mocked(aiActionsService);
const renderPage = () => render(<MemoryRouter><ToastProvider><Inbox /></ToastProvider></MemoryRouter>);

const waiting = (id: number, actionId: string, over = {}) => item(id, {
  kind: 'alert', event: 'ai_action_waiting', title: 'AI action waiting', message: `Set order ${id} to preparing`, actorName: 'Stock bot',
  data: { aiActionId: actionId, summary: `Set order ${id} to preparing`, before: { status: 'confirmed' }, after: { status: 'preparing' }, agentName: 'Stock bot' }, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  useInboxStore.getState().stop();
  vi.mocked(getSocket).mockReturnValue(null);
  useAuthStore.setState({ user: { id: 1, email: 'a@b.c', firstName: 'A', lastName: 'B', role: 'admin', createdAt: '', updatedAt: '' } as never });
  inbox.counts.mockResolvedValue(COUNTS);
  useInboxStore.setState({ counts: COUNTS });
  inbox.listReminders.mockResolvedValue([]);
  inbox.list.mockResolvedValue({ items: [waiting(1, 'a-1'), waiting(2, 'a-2')], nextCursor: null });
});
afterEach(() => useInboxStore.getState().stop());

describe('Inbox: AI action waiting', () => {
  it('shows the summary, before and after, the agent and the time, with Confirm and Reject', async () => {
    renderPage();
    const rows = await screen.findAllByTestId('inbox-row');
    const card = within(rows[0]).getByTestId('ai-action');
    expect(within(card).getByText('Set order 1 to preparing')).toBeInTheDocument();
    expect(within(card).getByText('status: confirmed')).toBeInTheDocument();
    expect(within(card).getByText('status: preparing')).toBeInTheDocument();
    expect(within(rows[0]).getByText('Stock bot')).toBeInTheDocument();
    expect(rows[0].querySelector('time')).not.toBeNull();
    expect(within(card).getByRole('button', { name: 'Confirm' })).toBeInTheDocument();
    expect(within(card).getByRole('button', { name: 'Reject' })).toBeInTheDocument();
  });

  it('B1: a side with nothing to show is left out, and a labelled field reads without a leading space', async () => {
    inbox.list.mockResolvedValue({
      items: [waiting(1, 'a-9', { data: { aiActionId: 'a-9', summary: 'Add a comment on order 1', before: null, after: { 'Total amount': 'GH₵200', 'Cash held': 'GH₵10' }, agentName: 'Stock bot' } })],
      nextCursor: null,
    });
    renderPage();
    const card = within((await screen.findAllByTestId('inbox-row'))[0]).getByTestId('ai-action');
    expect(within(card).queryByText('Before')).toBeNull();
    expect(within(card).getByText('After')).toBeInTheDocument();
    expect(within(card).getByText('total amount: GH₵200, cash held: GH₵10')).toBeInTheDocument();
  });

  it('Confirm calls the API, takes the row away and says it ran', async () => {
    ai.confirm.mockResolvedValue({ actionId: 'a-1', status: 'done' });
    renderPage();
    const rows = await screen.findAllByTestId('inbox-row');
    await userEvent.click(within(rows[0]).getByRole('button', { name: 'Confirm' }));
    await waitFor(() => expect(ai.confirm).toHaveBeenCalledWith('a-1'));
    await waitFor(() => expect(screen.getAllByTestId('inbox-row')).toHaveLength(1));
    expect(await screen.findByText('Confirmed. The change ran.')).toBeInTheDocument();
  });

  it('a confirm that fails says why', async () => {
    ai.confirm.mockResolvedValue({ actionId: 'a-1', status: 'failed', reason: 'This changed. Review again.' });
    renderPage();
    const rows = await screen.findAllByTestId('inbox-row');
    await userEvent.click(within(rows[0]).getByRole('button', { name: 'Confirm' }));
    expect(await screen.findByText('It did not run: This changed. Review again.')).toBeInTheDocument();
  });

  it('Reject asks for a reason, sends it, and takes the row away', async () => {
    ai.reject.mockResolvedValue(undefined);
    renderPage();
    const rows = await screen.findAllByTestId('inbox-row');
    await userEvent.click(within(rows[0]).getByRole('button', { name: 'Reject' }));
    await userEvent.type(within(rows[0]).getByRole('textbox', { name: 'Reason for rejecting' }), 'Wrong order');
    await userEvent.click(within(rows[0]).getByRole('button', { name: 'Reject this change' }));
    await waitFor(() => expect(ai.reject).toHaveBeenCalledWith('a-1', 'Wrong order'));
    await waitFor(() => expect(screen.getAllByTestId('inbox-row')).toHaveLength(1));
  });

  it('Confirm all lists what did not run and offers "Confirm the next 50" when more remain', async () => {
    ai.confirmAll.mockResolvedValue({
      done: [{ actionId: 'a-1', summary: 'Set order 1 to preparing' }],
      failed: [{ actionId: 'a-2', summary: 'Set order 2 to preparing', reason: 'This changed. Review again.' }],
      skipped: [{ actionId: 'a-3', summary: 'Receive shipment 4', reason: 'Money and stock changes are confirmed one by one.' }],
      remaining: 7,
    });
    renderPage();
    await screen.findAllByTestId('inbox-row');
    await userEvent.click(screen.getByRole('button', { name: 'Confirm all (2)' }));
    await waitFor(() => expect(ai.confirmAll).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(document.querySelector('.aiall')).not.toBeNull());
    const panel = document.querySelector('.aiall') as HTMLElement;
    expect(within(panel).getByRole('heading')).toHaveTextContent('1 change did not run, 1 left for you to confirm one by one');
    expect(within(panel).getByText('Receive shipment 4')).toBeInTheDocument();
    expect(within(panel).getByText('Money and stock changes are confirmed one by one.')).toBeInTheDocument();
    expect(within(panel).getByText('Set order 2 to preparing')).toBeInTheDocument();
    expect(within(panel).getByText('This changed. Review again.')).toBeInTheDocument();
    expect(await screen.findByRole('button', { name: 'Confirm the next 50' })).toBeInTheDocument();
  });

  it('has no Confirm all button when nothing waits', async () => {
    inbox.list.mockResolvedValue({ items: [item(3, { title: 'Order 3 assigned' })], nextCursor: null });
    renderPage();
    await screen.findByText('Order 3 assigned');
    expect(screen.queryByRole('button', { name: /^Confirm all/ })).not.toBeInTheDocument();
  });
});
