import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { deliveryAgentConfig } from '../../config/dashboards/deliveryAgentConfig';
import { OrdersAwaitingWidget } from '../../components/dashboard/widgets/OrdersAwaitingWidget';
import { ORDER_STATUS_LABELS } from '../../utils/orderStatus';

// Sentence case: only the first word of a title starts with a capital.
const titleCase = /^\S+( [A-Z]\w*)+$/;

describe('agent home wording', () => {
  it('every title and date-range label is sentence case', () => {
    const texts = [
      deliveryAgentConfig.title,
      ...deliveryAgentConfig.statCards.map((c) => c.title),
      ...deliveryAgentConfig.charts.map((c) => c.title),
      ...deliveryAgentConfig.dateRangePresets.map((p) => p.label),
      deliveryAgentConfig.defaultDateRange.label,
    ];
    for (const t of texts) expect(t, t).not.toMatch(titleCase);
  });

  it('the pickup widget is picked by its data source, not by its title text', () => {
    const config = { id: 'p', type: 'ordersAwaiting', title: 'Anything at all', dataSource: 'readyForPickup', gridPosition: { row: 1, col: 1 }, height: 300 } as never;
    render(<OrdersAwaitingWidget config={config} data={[]} />);
    expect(screen.getByText('No orders to pick up')).toBeInTheDocument();
  });

  it('the shared status model says "Out for delivery", not "Transit"', () => {
    expect(ORDER_STATUS_LABELS.out_for_delivery).toBe('Out for delivery');
  });
});
