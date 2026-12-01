import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { DrawerSummary } from '../../pages/deliveries/DrawerSummary';
import { useConfigStore } from '../../stores/configStore';
import type { PartnerDetail } from '../../services/delivery-partners.service';
import { PARTNERS } from '../fixtures/deliveriesList';

vi.mock('../../services/orders.service', () => ({ ordersService: { listOrders: () => Promise.resolve({ rows: [], pagination: { page: 1, limit: 10, total: 0, pages: 0 } }) } }));

const PARTNER = {
  id: 1, name: 'Logiswift', kind: 'company', email: 'l@x.test', phoneNumber: null, vehicleType: null, vehicleId: null, stockLocation: null,
  profile: { daysToPay: 9, isTrial: false, dataSource: 'csv', baseTown: 'Accra' },
} as unknown as PartnerDetail;

const show = (row: (typeof PARTNERS)[number] | null) => {
  useConfigStore.setState({ currency: 'GHS', loaded: true });
  return render(<MemoryRouter><DrawerSummary partner={PARTNER} row={row} target={60} /></MemoryRouter>);
};
const cash = () => screen.getByText('Cash held').closest('div') as HTMLElement;

describe('Drawer Summary', () => {
  it('shows the figures of the table row (closed in the period) and the partner balance as cash held', () => {
    show({ ...PARTNERS[0], cashHeld: '2320.00' });
    expect(screen.getByText('Delivered').nextSibling).toHaveTextContent('220'); // the same row as the table: not 0
    expect(screen.getByText('Out now').nextSibling).toHaveTextContent('100');
    expect(cash()).toHaveTextContent('GH₵2,320');
  });

  it('shows a dash for cash held without a balance (no financial:view, or the partner is not in the list)', () => {
    const { unmount } = show({ ...PARTNERS[0], cashHeld: undefined });
    expect(cash()).toHaveTextContent('—');
    unmount();
    show(null);
    expect(cash()).toHaveTextContent('—');
  });
});
