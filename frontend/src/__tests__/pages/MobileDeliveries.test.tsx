import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import MobileDeliveries from '../../pages/mobile/MobileDeliveries';
import MobileDeliveryDetail from '../../pages/mobile/MobileDeliveryDetail';
import { storeDay } from '../../utils/format';

const getAgentOrders = vi.fn();
const getDeliveryByOrderId = vi.fn();
const updateOrderStatus = vi.fn();
vi.mock('react-hot-toast', () => ({ default: { success: vi.fn(), error: vi.fn() } }));
vi.mock('../../stores/authStore', () => ({ useAuthStore: () => ({ user: { id: 9, role: 'delivery_agent' } }) }));
vi.mock('../../services/deliveries.service', async (orig) => ({
  ...(await orig<typeof import('../../services/deliveries.service')>()),
  deliveriesService: {
    getAgentOrders: (...a: unknown[]) => getAgentOrders(...a),
    getDeliveryByOrderId: (...a: unknown[]) => getDeliveryByOrderId(...a),
    getDeliveryById: vi.fn(),
  },
}));
vi.mock('../../services/orders.service', () => ({ ordersService: { updateOrderStatus: (...a: unknown[]) => updateOrderStatus(...a) } }));

const row = (status: string, orderId = 1) => ({
  id: -orderId, orderId, agentId: 9, scheduledTime: '2026-12-01T04:46:00.000Z', actualDeliveryTime: '2026-12-01T04:46:00.000Z',
  deliveryAttempts: 0, proofType: null, proofData: null, proofImageUrl: null, recipientName: null, recipientPhone: null, notes: null,
  createdAt: '2026-11-30T10:00:00.000Z', updatedAt: '2026-12-01T04:46:00.000Z',
  order: { id: orderId, status, totalAmount: 200, paymentStatus: 'pending', deliveryAddress: '1 Test Rd', deliveryState: 'Ashanti', deliveryArea: 'Kumasi', notes: null, customer: { firstName: 'Ama', lastName: 'Mensah', phoneNumber: '+233200000000' } },
  agent: null,
});

beforeEach(() => {
  [getAgentOrders, getDeliveryByOrderId, updateOrderStatus].forEach((m) => m.mockReset());
});

describe('/m deliveries list', () => {
  it('asks for today in store time, shows finished orders with their status and the store-time clock', async () => {
    getAgentOrders.mockResolvedValue({
      deliveries: [row('delivered', 1), row('failed_delivery', 2)],
      pagination: { page: 1, limit: 20, total: 2, pages: 1 },
      statusCounts: { all: 2, delivered: 1, failed_delivery: 1 },
    });
    render(<MemoryRouter><MobileDeliveries /></MemoryRouter>);
    await screen.findByText('Delivered');
    expect(screen.getByText('Failed delivery')).toBeInTheDocument();
    expect(screen.getAllByText('04:46')).toHaveLength(2);
    const today = storeDay();
    expect(getAgentOrders).toHaveBeenCalledWith(expect.objectContaining({ startDate: today, endDate: today }));
    expect(screen.getByRole('tab', { name: 'Done (2)' })).toBeInTheDocument();

    await userEvent.click(screen.getByRole('tab', { name: 'Done (2)' }));
    await waitFor(() => expect(getAgentOrders).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'delivered,failed_delivery', startDate: today })));
  });
});

describe('/m deliveries tabs at phone width', () => {
  it('shows four tabs, All / Pickup / Transit / Done, in the equal-width `fit` container', async () => {
    getAgentOrders.mockResolvedValue({
      deliveries: [], pagination: { page: 1, limit: 20, total: 0, pages: 0 }, statusCounts: { all: 0 },
    });
    render(<MemoryRouter><MobileDeliveries /></MemoryRouter>);
    const list = await screen.findByRole('tablist', { name: 'Filter deliveries' });
    expect(list).toHaveClass('m-chips', 'fit');
    const tabs = within(list).getAllByRole('tab');
    expect(tabs).toHaveLength(4);
    expect(tabs.map((t) => (t.textContent ?? '').replace(/\s*\(\d+\)$/, ''))).toEqual(['All', 'Pickup', 'Transit', 'Done']);
  });
});

describe('/m delivery detail', () => {
  it('after "Failed" the detail shows the new state: no action buttons', async () => {
    getDeliveryByOrderId.mockResolvedValueOnce(row('out_for_delivery')).mockResolvedValue(row('failed_delivery'));
    updateOrderStatus.mockResolvedValue({});
    render(
      <MemoryRouter initialEntries={['/m/deliveries/order/1']}>
        <Routes><Route path="/m/deliveries/order/:orderId" element={<MobileDeliveryDetail />} /></Routes>
      </MemoryRouter>,
    );
    await userEvent.click(await screen.findByRole('button', { name: 'Failed' }));
    await userEvent.type(screen.getByLabelText('Reason'), 'Phone off');
    await userEvent.click(screen.getByRole('button', { name: 'Submit' }));
    await screen.findByText('Delivery failed');
    expect(screen.queryByRole('button', { name: 'Mark delivered' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Failed' })).not.toBeInTheDocument();
    expect(getDeliveryByOrderId).toHaveBeenCalledTimes(2);
  });

  it('a delivered order shows a tick in the last step, not the number 3', async () => {
    getDeliveryByOrderId.mockResolvedValue(row('delivered'));
    render(
      <MemoryRouter initialEntries={['/m/deliveries/order/1']}>
        <Routes><Route path="/m/deliveries/order/:orderId" element={<MobileDeliveryDetail />} /></Routes>
      </MemoryRouter>,
    );
    const steps = await screen.findByRole('list', { name: 'Delivery progress' });
    expect(steps.textContent).not.toMatch(/[123]/);
    expect(steps.querySelectorAll('.m-dot.on svg')).toHaveLength(3);
  });
});
