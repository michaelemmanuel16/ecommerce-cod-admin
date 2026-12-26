import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { PlatformDashboard } from '../../pages/PlatformDashboard';
import { usePlatformStore } from '../../stores/platformStore';

describe('PlatformDashboard', () => {
  beforeEach(() => {
    usePlatformStore.setState({
      metrics: { totalTenants: 3, activeTenants: 2, suspendedTenants: 0, mrr: 45000, activeUsers: 5 },
      trends: [], isLoading: false, fetchMetrics: vi.fn(), fetchTrends: vi.fn(),
    } as never);
  });

  it('shows the monthly revenue in naira, the currency the plans are sold in', () => {
    render(<PlatformDashboard />);
    expect(screen.getByText('₦45,000')).toBeInTheDocument();
    expect(document.body.textContent).not.toContain('$');
  });
});
