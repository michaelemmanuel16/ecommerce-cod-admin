import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { StatCardWidget } from '../../../components/dashboard/widgets/StatCardWidget';

const config = {
  id: 'my-earnings', type: 'stat', title: 'My earnings', icon: 'DollarSign', dataSource: 'calculated.myEarnings', format: 'currency',
  subtitle: { template: 'From {count} deliveries', dataSources: { count: 'agentPerformance.completedDeliveries' } },
} as never;
const full = { agentPerformance: { completedDeliveries: 2 } } as never;

describe('stat card sub-line', () => {
  it('shows no source under an empty value', () => {
    render(<StatCardWidget config={config} data={undefined} fullDashboardData={full} />);
    expect(screen.queryByText(/From 2 deliveries/)).not.toBeInTheDocument();
  });

  it('keeps the sub-line when there is a value', () => {
    render(<StatCardWidget config={config} data={'40.00'} fullDashboardData={full} />);
    expect(screen.getByText(/From 2 deliveries/)).toBeInTheDocument();
  });
});
