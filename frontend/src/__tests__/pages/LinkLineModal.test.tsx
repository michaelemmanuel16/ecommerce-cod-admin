import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { AxiosError } from 'axios';
import { MemoryRouter } from 'react-router-dom';
import { Findings } from '../../pages/financial/Findings';
import { ToastProvider } from '../../components/ui-v2';
import { clearBlockCache } from '../../pages/financial/profit/useBlock';
import { useConfigStore } from '../../stores/configStore';
import { useShellStore } from '../../stores/shellStore';

const svc = vi.hoisted(() => ({ list: vi.fn(), line: vi.fn(), previewLink: vi.fn(), linkLine: vi.fn() }));
vi.mock('../../services/findings.service', async (orig) => ({
  ...(await orig<typeof import('../../services/findings.service')>()),
  findingsService: { list: svc.list }, findingAssignees: vi.fn().mockResolvedValue([]),
}));
vi.mock('../../services/partner-settlements.service', () => ({ partnerSettlementsService: { line: svc.line, previewLink: svc.previewLink, linkLine: svc.linkLine } }));
let role = 'super_admin';
vi.mock('../../hooks/usePermissions', () => ({ usePermissions: () => ({ can: () => true, user: { role } }) }));

const finding = (over = {}) => ({
  id: 1, type: 'unmatched_line', status: 'open', subjectType: 'settlement_line', subjectId: '77', amount: 175, note: 'Settlement LW-1, line "8WT4": The order is out for delivery, not delivered.',
  explanation: null, assigneeId: null, assignee: null, resolvedById: null, resolvedAt: null, createdAt: '2026-12-11T10:00:00Z', ...over,
});
const line = (over = {}) => ({
  lineId: 77, externalOrderRef: '8WT4', expAmount: 200, charge: 35, net: 165, note: 'The order is out for delivery, not delivered', partnerName: 'Logiswift', reference: 'LW-1',
  payoutDate: '2026-12-10', heldAmount: 165, blockedReason: null, suggestedOrderId: 1042, ...over,
});
const plan = (over = {}) => ({
  orderId: 1042, customerName: 'Ama Mensah', orderAmount: 200, expAmount: 200, feeBooked: 25, charge: 35, appliedToOrder: 165, orderLeftUnpaid: 0,
  heldBefore: 165, heldAfter: 0, statusBefore: 'unmatched', statusAfter: 'matched', shortAmount: 0, unmatchedLinesLeft: 0, ...over,
});
const refused = (error: string) => Object.assign(new AxiosError('x'), { response: { status: 409, data: { error } } });
const show = (f = finding()) => {
  svc.list.mockResolvedValue({ items: [{ key: `finding:${f.id}`, payout: null, findings: [f] }], pagination: { page: 1, limit: 25, total: 1, pages: 1 } });
  render(<MemoryRouter><ToastProvider><Findings /></ToastProvider></MemoryRouter>);
};
const openModal = async () => userEvent.click(await screen.findByRole('button', { name: 'Link to order' }));
const submit = () => screen.getAllByRole('button', { name: 'Link to order' }).at(-1)!;

beforeEach(() => {
  clearBlockCache();
  Object.values(svc).forEach((m) => m.mockReset());
  role = 'super_admin';
  useConfigStore.setState({ currency: 'GHS' });
  useShellStore.setState({ fetchCounts: vi.fn().mockResolvedValue(undefined) });
  svc.line.mockResolvedValue(line());
  svc.previewLink.mockResolvedValue(plan());
  svc.linkLine.mockResolvedValue(undefined);
});

describe('Link a payout line to an order', () => {
  it('opens with the suggested order and its plan, links it and loads the list again', async () => {
    show();
    await openModal();
    expect(await screen.findByLabelText('Order number')).toHaveValue('1042');
    const changes = await screen.findByRole('region', { name: 'What the link changes' });
    expect(changes).toHaveTextContent('Ama Mensah');
    expect(changes).toHaveTextContent('Paid to the order: GH₵165');
    expect(changes).toHaveTextContent('Delivery fee: GH₵25 to GH₵35');
    expect(changes).toHaveTextContent('Payout: Lines to check to Matched');
    await userEvent.click(submit());
    await waitFor(() => expect(svc.linkLine).toHaveBeenCalledWith(77, 1042));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(svc.list.mock.calls.length).toBeGreaterThan(1);
  });

  it('shows why an order is refused and keeps the button off', async () => {
    svc.line.mockResolvedValue(line({ suggestedOrderId: null }));
    svc.previewLink.mockRejectedValue(refused('Order #7 cannot take this line. The order is out for delivery, not delivered.'));
    show();
    await openModal();
    const field = await screen.findByLabelText('Order number');
    expect(submit()).toBeDisabled();
    await userEvent.type(field, 'abc');
    expect(screen.getByText('Enter the order number, for example 1042.')).toBeInTheDocument();
    expect(svc.previewLink).not.toHaveBeenCalled();
    await userEvent.clear(field);
    await userEvent.type(field, '#7');
    expect(await screen.findByRole('alert')).toHaveTextContent('out for delivery, not delivered');
    expect(submit()).toBeDisabled();
  });

  it('warns when the order amount differs from what the partner collected', async () => {
    svc.previewLink.mockResolvedValue(plan({ orderAmount: 180 }));
    show();
    await openModal();
    expect(await screen.findByText(/Check that this is the right order/)).toBeInTheDocument();
  });

  it('a line that cannot be linked says why and has no order field; a failed load offers Try again', async () => {
    svc.line.mockRejectedValueOnce(new Error('x')).mockResolvedValue(line({ blockedReason: 'The held money of this payout was written off, so it cannot pay an order', suggestedOrderId: null }));
    show();
    await openModal();
    await userEvent.click(await screen.findByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('written off');
    expect(screen.queryByLabelText('Order number')).not.toBeInTheDocument();
  });

  it('is off for a manager, there for an explained line, and gone for a closed one', async () => {
    role = 'manager';
    show();
    const button = await screen.findByRole('button', { name: 'Link to order' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(button);
    expect(svc.line).not.toHaveBeenCalled();
  });

  it.each([['explained', 1], ['closed', 0]])('a line whose Finding is %s shows %i link button', async (status, count) => {
    show(finding({ status }));
    await screen.findByRole('table', { name: 'Findings' });
    expect(screen.queryAllByRole('button', { name: 'Link to order' })).toHaveLength(count);
  });
});
