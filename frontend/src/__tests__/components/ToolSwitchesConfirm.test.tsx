import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ToolSwitches } from '../../pages/staff/ToolSwitches';
import { rolesService } from '../../services/roles.service';
import { ROLES, TOOL_CATALOG, roleCard } from '../fixtures/staff';

vi.mock('../../services/roles.service', async (orig) => ({
  ...(await orig<typeof import('../../services/roles.service')>()),
  rolesService: { setTools: vi.fn(), setConfirmFree: vi.fn() },
}));

const svc = vi.mocked(rolesService);
const [CALL] = ROLES;
const WRITE_LABELS = TOOL_CATALOG.filter((t) => t.kind === 'write').map((t) => t.label);
const confirmBox = (label: string) => screen.getByRole('checkbox', { name: `Needs confirm: ${label}` }) as HTMLInputElement;
const render_ = (role = roleCard(CALL, { tools: TOOL_CATALOG.map((t) => t.key), confirmLocked: ['record_payout', 'adjust_stock'], confirmFreeTools: ['update_order_status'] }), editable = true, onChanged = vi.fn()) => {
  render(<ToolSwitches role={role} editable={editable} onChanged={onChanged} />);
  return onChanged;
};

beforeEach(() => vi.clearAllMocks());

describe('ToolSwitches: "Needs confirm"', () => {
  it('a write switch that is off cannot be set to run without confirm', () => {
    render_(roleCard(CALL, { tools: [], confirmFreeTools: [] }));
    for (const label of WRITE_LABELS) expect(confirmBox(label)).toBeDisabled();
  });

  it('renders one toggle on each write switch and none on a read switch', () => {
    render_();
    expect(screen.getAllByRole('checkbox', { name: /^Needs confirm: / })).toHaveLength(WRITE_LABELS.length);
    for (const label of WRITE_LABELS) expect(confirmBox(label)).toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'Needs confirm: View orders' })).not.toBeInTheDocument();
    // The tool switches are unchanged
    expect(screen.getAllByRole('switch')).toHaveLength(TOOL_CATALOG.length);
  });

  it('shows on for a switch that is not on the no-confirm list, and off for one that is', () => {
    render_();
    expect(confirmBox('Assign orders').checked).toBe(true);
    expect(confirmBox('Update order status').checked).toBe(false);
  });

  it('locks the switches the server names (money or destructive): on, disabled, with the reason, and a click saves nothing', async () => {
    render_();
    for (const label of ['Record payout', 'Adjust stock']) {
      const box = confirmBox(label);
      expect(box.checked).toBe(true);
      expect(box).toBeDisabled();
    }
    expect(screen.getAllByText('Always needs confirm: it moves money or stock.')).toHaveLength(2);
    expect(confirmBox('Assign orders')).toBeEnabled();
    await userEvent.click(confirmBox('Record payout'));
    expect(svc.setConfirmFree).not.toHaveBeenCalled();
  });

  it('the edit switch is locked and the status switch is freeable (M12-T15 split)', () => {
    render_(roleCard(CALL, { tools: TOOL_CATALOG.map((t) => t.key), confirmLocked: ['edit_orders'], confirmFreeTools: ['update_order_status'] }));
    expect(confirmBox('Edit orders').checked).toBe(true);
    expect(confirmBox('Edit orders')).toBeDisabled();
    expect(confirmBox('Update order status')).toBeEnabled();
    expect(confirmBox('Update order status').checked).toBe(false);
  });

  it('the lock comes from the role view: a switch is locked only when the server lists it', () => {
    render_(roleCard(CALL, { tools: TOOL_CATALOG.map((t) => t.key), confirmLocked: [] }));
    expect(confirmBox('Record payout')).toBeEnabled();
  });

  it('turning one off saves the new list through the API and asks the cards to read again', async () => {
    svc.setConfirmFree.mockResolvedValue(['update_order_status', 'call_customers']);
    const onChanged = render_();
    await userEvent.click(confirmBox('Call customers'));
    await waitFor(() => expect(svc.setConfirmFree).toHaveBeenCalledWith(CALL.roleId, ['update_order_status', 'call_customers']));
    await waitFor(() => expect(confirmBox('Call customers').checked).toBe(false));
    expect(onChanged).toHaveBeenCalled();
  });

  it('turning one back on removes it from the list', async () => {
    svc.setConfirmFree.mockResolvedValue([]);
    render_();
    await userEvent.click(confirmBox('Update order status'));
    await waitFor(() => expect(svc.setConfirmFree).toHaveBeenCalledWith(CALL.roleId, []));
    await waitFor(() => expect(confirmBox('Update order status').checked).toBe(true));
  });

  it('a refusal from the API leaves the toggle where it was and shows its words', async () => {
    svc.setConfirmFree.mockRejectedValue({ response: { data: { message: 'Needs confirm cannot be turned off for: record_payout' } } });
    render_();
    await userEvent.click(confirmBox('Assign orders'));
    expect(await screen.findByRole('alert')).toHaveTextContent('Needs confirm cannot be turned off for: record_payout');
    expect(confirmBox('Assign orders').checked).toBe(true);
  });

  it('is disabled for a person who may not edit roles', () => {
    render_(undefined, false);
    expect(confirmBox('Assign orders')).toBeDisabled();
  });

  it('has no toggles on an Admin agent role (Owner, Admin)', () => {
    render_(roleCard({ roleId: 9, name: 'Admin', presetRole: 'admin', payPolicy: CALL.payPolicy }, { adminAgent: true }));
    expect(screen.queryByRole('checkbox', { name: /^Needs confirm: / })).not.toBeInTheDocument();
    expect(screen.queryByText('Needs confirm')).not.toBeInTheDocument();
    expect(screen.getAllByRole('switch')).toHaveLength(TOOL_CATALOG.length);
  });

  it('has no toggles on the Owner role or a system role', () => {
    const { unmount } = render(<ToolSwitches role={roleCard({ roleId: 9, name: 'Owner', presetRole: 'super_admin', payPolicy: CALL.payPolicy })} editable onChanged={vi.fn()} />);
    expect(screen.queryByRole('checkbox', { name: /^Needs confirm: / })).not.toBeInTheDocument();
    unmount();
    render(<ToolSwitches role={roleCard(CALL, { isSystem: true })} editable onChanged={vi.fn()} />);
    expect(screen.queryByRole('checkbox', { name: /^Needs confirm: / })).not.toBeInTheDocument();
    expect(within(document.body).getAllByRole('switch')).toHaveLength(TOOL_CATALOG.length);
  });
});
