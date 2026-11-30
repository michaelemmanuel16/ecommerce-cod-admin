import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { StatusCell } from '../../pages/orders/StatusCell';
import { row } from '../fixtures/ordersList';
import type { OrderListRow } from '../../services/orders.service';

const rowWith = (flags: OrderListRow['flags']): OrderListRow => row(1, { flags });

describe('Orders StatusCell flags', () => {
  it('does not show no_call_rep on the row: the Call rep column already says Unassigned', () => {
    render(<StatusCell row={rowWith([{ code: 'no_call_rep', label: 'No call rep' }])} />);
    expect(screen.queryByText(/No call rep/)).not.toBeInTheDocument();
  });

  it('shows the other flag as plain text, and its "+n" does not count no_call_rep', () => {
    const { container } = render(
      <StatusCell row={rowWith([
        { code: 'no_call_rep', label: 'No call rep' },
        { code: 'waiting_too_long', label: 'Waiting too long' },
        { code: 'digital_delivery_failed', label: 'Digital delivery failed' },
      ])} />,
    );
    expect(screen.getByText('Waiting too long +1')).toBeInTheDocument();
    expect(container.querySelector('.flag svg')).not.toBeNull();
  });
});
