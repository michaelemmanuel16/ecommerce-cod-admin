import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { PlatformTenants } from '../../pages/PlatformTenants';
import { usePlatformStore } from '../../stores/platformStore';

const listPlans = vi.fn();
const listTenants = vi.fn();
vi.mock('../../services/platform.service', () => ({
  platformService: { listPlans: (...a: unknown[]) => listPlans(...a), listTenants: (...a: unknown[]) => listTenants(...a) },
}));

beforeEach(() => {
  listPlans.mockReset();
  listTenants.mockReset();
  listTenants.mockResolvedValue({ tenants: [], total: 0, page: 1, totalPages: 1 });
  usePlatformStore.setState({ plans: [], tenants: [] });
});

describe('PlatformTenants plan filter (M3-T68)', () => {
  it('lists free, starter, growth, scale and enterprise from GET /api/platform/plans', async () => {
    listPlans.mockResolvedValue({
      plans: [
        { id: '1', name: 'free', displayName: 'Free', priceGHS: '0' },
        { id: '5', name: 'starter', displayName: 'Starter', priceGHS: '0' },
        { id: '2', name: 'growth', displayName: 'Growth', priceGHS: '0' },
        { id: '3', name: 'scale', displayName: 'Scale', priceGHS: '0' },
        { id: '4', name: 'enterprise', displayName: 'Enterprise', priceGHS: '0' },
      ],
    });
    render(<MemoryRouter><PlatformTenants /></MemoryRouter>);
    await waitFor(() => expect(screen.getByRole('option', { name: 'Growth' })).toBeInTheDocument());
    const labels = screen.getAllByRole('option').map((o) => o.textContent);
    expect(labels).toEqual(expect.arrayContaining(['All Plans', 'Free', 'Starter', 'Growth', 'Scale', 'Enterprise']));
    expect(screen.queryByRole('option', { name: 'Pro' })).toBeNull();
  });

  it('filters by the real trial status and labels a trial account', async () => {
    listPlans.mockResolvedValue({ plans: [] });
    listTenants.mockResolvedValue({
      tenants: [{ id: 't1', name: 'Ada Stores', slug: 'ada-stores', subscriptionStatus: 'trialing', currentPlan: { name: 'starter', displayName: 'Starter' }, _count: { users: 1, orders: 0 }, createdAt: '2026-12-26T00:00:00.000Z' }],
      total: 1, page: 1, totalPages: 1,
    });
    render(<MemoryRouter><PlatformTenants /></MemoryRouter>);
    const row = (await screen.findByText('Ada Stores')).closest('tr')!;
    expect(row).toHaveTextContent('Trial');
    expect(row).not.toHaveTextContent('trialing');
    expect(screen.getByRole('option', { name: 'Trial' })).toHaveValue('trialing');
  });
});
