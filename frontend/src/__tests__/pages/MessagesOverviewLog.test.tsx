import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { ToastProvider } from '../../components/ui-v2';
import { Messages } from '../../pages/Messages';
import { figures, logRow } from '../fixtures/messages';

const svc = vi.hoisted(() => ({ overview: vi.fn(), log: vi.fn(), listConversations: vi.fn(), retry: vi.fn() }));
vi.mock('../../services/messages.service', () => ({ messagesService: svc }));
vi.mock('../../services/communication.service', () => ({ communicationService: { getCampaigns: vi.fn().mockResolvedValue([]) } }));
vi.mock('../../hooks/usePermissions', () => ({
  usePermissions: () => ({ user: { id: 5, role: 'manager' }, isManager: true, isAdmin: false, can: (r: string, a: string) => r === 'messages' && a === 'view' }),
}));

// One number, used by the tile and by the log: both screens must show what the API says
const SENT = 120;
const renderPage = (path = '/messages') => render(
  <ToastProvider>
    <MemoryRouter initialEntries={[path]}>
      <Routes><Route path="/messages" element={<Messages />} /></Routes>
    </MemoryRouter>
  </ToastProvider>,
);

beforeEach(() => {
  vi.clearAllMocks();
  svc.overview.mockResolvedValue({ channels: {}, total: figures({ sent: SENT, delivered: 110, deliveredRate: 91.7, read: 60, readRate: 50, failed: 6, failedRate: 5, replied: 12, replyRate: 10, skipped: 3 }) });
  svc.log.mockResolvedValue({ items: [logRow(), logRow({ id: 2, status: 'failed', errorMessage: 'Number is not on WhatsApp', order: null, customer: null, recipient: '+233249999999' })], total: SENT, nextCursor: null });
  svc.listConversations.mockResolvedValue({ items: [], nextCursor: null });
});

describe('Messages page: Overview', () => {
  it('opens on Overview and shows the counts and rates the API gives, for This month', async () => {
    renderPage();
    const sent = (await screen.findByText('Sent', { selector: '.kpi .l' })).closest('.kpi') as HTMLElement;
    expect(within(sent).getByText('120')).toBeInTheDocument();
    const delivered = screen.getByText('Delivered', { selector: '.kpi .l' }).closest('.kpi') as HTMLElement;
    expect(within(delivered).getByText('110')).toBeInTheDocument();
    expect(within(delivered).getByText(/91\.7% of sent/)).toBeInTheDocument();
    expect(screen.getByText('Failed', { selector: '.kpi .l' }).closest('.kpi')).toHaveTextContent('5% of sent');
    const first = svc.overview.mock.calls[0][0];
    expect(first.from).toMatch(/^\d{4}-\d{2}-01$/);
    expect(first.channel).toBeUndefined();
  });

  it('a new range or channel asks the API again', async () => {
    const user = userEvent.setup();
    renderPage();
    await screen.findByText('Sent', { selector: '.kpi .l' });
    await user.click(screen.getByRole('button', { name: 'Today' }));
    await waitFor(() => { const a = svc.overview.mock.calls.at(-1)![0]; expect(a.from).toBe(a.to); });
    await user.selectOptions(screen.getByLabelText('Channel'), 'sms');
    await waitFor(() => expect(svc.overview.mock.calls.at(-1)![0].channel).toBe('sms'));
  });

  it('shows a dash for a rate when nothing was sent', async () => {
    svc.overview.mockResolvedValue({ channels: {}, total: figures({ sent: 0, delivered: 0, read: 0, failed: 0, replied: 0, skipped: 0, deliveredRate: null, readRate: null, failedRate: null, replyRate: null }) });
    renderPage();
    expect((await screen.findByText('Delivered', { selector: '.kpi .l' })).closest('.kpi')).toHaveTextContent('- of sent');
  });

  it('a tile links to the log with its status and range, and that log shows the same total', async () => {
    renderPage();
    const sent = (await screen.findByText('Sent', { selector: '.kpi .l' })).closest('.kpi') as HTMLElement;
    const link = within(sent).getByRole('link', { name: /Show sent messages in the log/ });
    expect(link).toHaveAttribute('href', '/messages?tab=log&status=sent&range=month');
    renderPage('/messages?tab=log&status=sent&range=month');
    expect(await screen.findByText(`Showing 50 of ${SENT} messages`)).toBeInTheDocument();
    expect(svc.log.mock.calls.at(-1)![0]).toMatchObject({ status: 'sent' });
  });
});

describe('Messages page: Message log', () => {
  it('offers no Retry on a failed photo row', async () => {
    svc.log.mockResolvedValue({ items: [logRow({ status: 'failed', errorMessage: 'The upload failed', hasMedia: true })], total: 1, nextCursor: null });
    renderPage('/messages?tab=log');
    expect(await screen.findByText('The upload failed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Retry/ })).not.toBeInTheDocument();
  });

  it('lists rows with links to the customer and the order, and the failure reason', async () => {
    renderPage('/messages?tab=log');
    const row = (await screen.findByText('Ama Mensah')).closest('tr') as HTMLElement;
    expect(within(row).getByRole('link', { name: 'Ama Mensah' })).toHaveAttribute('href', '/customers/7');
    expect(within(row).getByRole('link', { name: '#55' })).toHaveAttribute('href', '/orders/55');
    expect(within(row).getByText('Delivered')).toBeInTheDocument();
    expect(screen.getByText('Number is not on WhatsApp')).toBeInTheDocument();
    expect(screen.getByText('+233249999999')).toBeInTheDocument();
  });

  it('shows "No messages yet" when there are none', async () => {
    svc.log.mockResolvedValue({ items: [], total: 0, nextCursor: null });
    renderPage('/messages?tab=log');
    expect(await screen.findByText('No messages yet')).toBeInTheDocument();
  });

  it('channel, status, range and search change the request, and a filter with no rows says so', async () => {
    const user = userEvent.setup();
    renderPage('/messages?tab=log');
    await screen.findByText('Ama Mensah');
    await user.selectOptions(screen.getByLabelText('Channel'), 'whatsapp');
    await user.selectOptions(screen.getByLabelText('Status'), 'failed');
    await user.selectOptions(screen.getByLabelText('Date range'), 'today');
    await user.type(screen.getByLabelText('Search by phone or name'), 'ama');
    await waitFor(() => expect(svc.log.mock.calls.at(-1)![0]).toMatchObject({ channel: 'whatsapp', status: 'failed', recipient: 'ama' }));
    const last = svc.log.mock.calls.at(-1)![0];
    expect(last.from).toBe(last.to);
    svc.log.mockResolvedValue({ items: [], total: 0, nextCursor: null });
    await user.selectOptions(screen.getByLabelText('Status'), 'read');
    expect(await screen.findByText('No message matches these filters')).toBeInTheDocument();
  });

  it('clips a long provider error so the row stays inside the page, and keeps the full text in the title', async () => {
    const raw = `WhatsApp API error 404: ${'{"error":"Template name does not exist in the translation"}'.repeat(6)}`;
    svc.log.mockResolvedValue({ items: [logRow({ id: 3, status: 'failed', errorMessage: raw })], total: 1, nextCursor: null });
    renderPage('/messages?tab=log');
    const reason = await screen.findByTitle(raw);
    expect(reason.textContent!.length).toBeLessThan(raw.length);
    expect(reason.textContent).toMatch(/\.\.\.$/);
    expect(reason).toHaveClass('err');
  });

  it('pages with the cursor from the API and goes back', async () => {
    svc.log.mockResolvedValueOnce({ items: [logRow({ id: 1 })], total: 120, nextCursor: 'CUR2' });
    svc.log.mockResolvedValueOnce({ items: [logRow({ id: 2, customer: { id: 8, name: 'Kofi Page Two' } })], total: 120, nextCursor: null });
    const user = userEvent.setup();
    renderPage('/messages?tab=log');
    await screen.findByText('Ama Mensah');
    await user.click(screen.getByRole('button', { name: 'Next page' }));
    expect(await screen.findByText('Kofi Page Two')).toBeInTheDocument();
    expect(svc.log.mock.calls.at(-1)![0].cursor).toBe('CUR2');
    svc.log.mockResolvedValue({ items: [logRow({ id: 1 })], total: 120, nextCursor: 'CUR2' });
    await user.click(screen.getByRole('button', { name: 'Previous page' }));
    expect(await screen.findByText('Ama Mensah')).toBeInTheDocument();
    expect(svc.log.mock.calls.at(-1)![0].cursor).toBeUndefined();
  });
});

describe('Messages page: Retry on failed rows', () => {
  it('shows Retry on failed rows only', async () => {
    renderPage('/messages?tab=log');
    await screen.findByText('Ama Mensah');
    expect(screen.getAllByRole('button', { name: 'Retry' })).toHaveLength(1);
    const failed = screen.getByText('Number is not on WhatsApp').closest('tr') as HTMLElement;
    expect(within(failed).getByRole('button', { name: 'Retry' })).toBeInTheDocument();
  });

  it('calls the service with the row id, says it sent, and reloads the list', async () => {
    svc.retry.mockResolvedValue({ sent: true, skipped: false });
    const user = userEvent.setup();
    renderPage('/messages?tab=log');
    await screen.findByText('Ama Mensah');
    const calls = svc.log.mock.calls.length;
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await user.click(await screen.findByRole('menuitem', { name: /Same number/ }));
    expect(svc.retry).toHaveBeenCalledWith(2);
    expect(await screen.findByText('Message sent again')).toBeInTheDocument();
    await waitFor(() => expect(svc.log.mock.calls.length).toBeGreaterThan(calls));
  });

  it('shows the server sentence when the retry is refused', async () => {
    const body = JSON.stringify({ message: 'This message was already sent again' });
    svc.retry.mockRejectedValue({ response: { status: 409, data: { message: 'This message was already sent again' } }, message: body });
    const user = userEvent.setup();
    renderPage('/messages?tab=log');
    await screen.findByText('Ama Mensah');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await user.click(await screen.findByRole('menuitem', { name: /Same number/ }));
    expect(await screen.findByText('This message was already sent again')).toBeInTheDocument();
  });

  const failedRow = (over: Record<string, unknown> = {}) => logRow({
    id: 2, status: 'failed', errorMessage: 'Number is not on WhatsApp', recipient: '+233249999999',
    knownNumbers: [{ label: 'Alternative phone', phone: '0244000111' }, { label: 'Main phone', phone: '+233245550182' }],
    canSaveAlternate: true, ...over,
  });
  const openMenu = async (row: ReturnType<typeof failedRow>) => {
    svc.log.mockResolvedValue({ items: [row], total: 1, nextCursor: null });
    svc.retry.mockResolvedValue({ sent: true, skipped: false });
    const user = userEvent.setup();
    renderPage('/messages?tab=log');
    await screen.findByText('Ama Mensah');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    return user;
  };
  const rowsOf = () => screen.getAllByRole('menuitem').map((i) => i.textContent);

  it('the menu lists the same number, the known numbers, then Add a new number', async () => {
    await openMenu(failedRow());
    expect(await screen.findByRole('menu')).toBeInTheDocument();
    expect(rowsOf()).toEqual([
      'Same number+233249999999', 'Alternative phone0244000111', 'Main phone+233245550182', 'Add a new number…',
    ]);
  });

  it('a known number retries with that number', async () => {
    const user = await openMenu(failedRow());
    await user.click(await screen.findByRole('menuitem', { name: /Main phone/ }));
    expect(svc.retry).toHaveBeenCalledWith(2, '+233245550182', undefined);
    expect(await screen.findByText('Message sent again')).toBeInTheDocument();
  });

  it('works with the keyboard: arrows move, Enter chooses, Escape closes', async () => {
    const user = await openMenu(failedRow());
    expect(await screen.findByRole('menuitem', { name: /Same number/ })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: /Alternative phone/ })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(svc.retry).toHaveBeenCalledWith(2, '0244000111', undefined);
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await screen.findByRole('menu');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });

  it('Add a new number opens the dialog with the field and the ticked save box; unticking sends false', async () => {
    const user = await openMenu(failedRow());
    await user.click(await screen.findByRole('menuitem', { name: 'Add a new number…' }));
    expect(await screen.findByText('The number that failed: +233249999999')).toBeInTheDocument();
    const box = screen.getByLabelText(/Save as this customer's alternative phone/);
    expect(box).toBeChecked();
    await user.type(screen.getByLabelText('Phone number'), '024 666 0000');
    await user.click(box);
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(svc.retry).toHaveBeenCalledWith(2, '0246660000', false);
    await waitFor(() => expect(screen.queryByLabelText('Phone number')).not.toBeInTheDocument());
  });

  it('sends true when the box stays ticked, and does not call for a too short number', async () => {
    const user = await openMenu(failedRow());
    await user.click(await screen.findByRole('menuitem', { name: 'Add a new number…' }));
    await user.type(await screen.findByLabelText('Phone number'), '123');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText(/9 to 15 digits/)).toBeInTheDocument();
    expect(svc.retry).not.toHaveBeenCalled();
    await user.clear(screen.getByLabelText('Phone number'));
    await user.type(screen.getByLabelText('Phone number'), '0246660000');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(svc.retry).toHaveBeenCalledWith(2, '0246660000', true);
  });

  it('hides the save box when the customer already has an alternative phone', async () => {
    const user = await openMenu(failedRow({ canSaveAlternate: false }));
    await user.click(await screen.findByRole('menuitem', { name: 'Add a new number…' }));
    expect(await screen.findByLabelText('Phone number')).toBeInTheDocument();
    expect(screen.queryByLabelText(/Save as this customer/)).not.toBeInTheDocument();
  });

  it('an email keeps the plain Retry button: no menu', async () => {
    const user = await openMenu(failedRow({ channel: 'email', knownNumbers: undefined }));
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(svc.retry).toHaveBeenCalledWith(2);
    void user;
  });

  it('disables the button and says Sending while the call runs', async () => {
    let done!: (v: { sent: boolean; skipped: boolean }) => void;
    svc.retry.mockReturnValue(new Promise((r) => { done = r; }));
    const user = userEvent.setup();
    renderPage('/messages?tab=log');
    await screen.findByText('Ama Mensah');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await user.click(await screen.findByRole('menuitem', { name: /Same number/ }));
    const busy = await screen.findByRole('button', { name: 'Sending…' });
    expect(busy).toBeDisabled();
    await user.click(busy);
    expect(svc.retry).toHaveBeenCalledTimes(1);
    done({ sent: true, skipped: false });
    await screen.findByRole('button', { name: 'Retry' });
  });

  it('says it was not sent when the provider fails again', async () => {
    svc.retry.mockResolvedValue({ sent: false, skipped: false, error: 'WhatsApp API error 500' });
    const user = userEvent.setup();
    renderPage('/messages?tab=log');
    await screen.findByText('Ama Mensah');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await user.click(await screen.findByRole('menuitem', { name: /Same number/ }));
    expect(await screen.findByText('Not sent: WhatsApp API error 500')).toBeInTheDocument();
    expect(screen.queryByText('Message sent again')).not.toBeInTheDocument();
  });

  it('says the channel is off when the send was skipped', async () => {
    svc.retry.mockResolvedValue({ sent: false, skipped: true, error: 'provider_disabled' });
    const user = userEvent.setup();
    renderPage('/messages?tab=log');
    await screen.findByText('Ama Mensah');
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await user.click(await screen.findByRole('menuitem', { name: /Same number/ }));
    expect(await screen.findByText('Not sent: this channel is switched off in Connections')).toBeInTheDocument();
  });
});
