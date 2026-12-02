import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { UserMenu } from '../../../components/shell/UserMenu';
import { useAuthStore } from '../../../stores/authStore';

const open = async (user: object, menu: string[] | null) => {
  useAuthStore.setState({ user: { id: 1, photoUrl: null, firstName: 'Ama', lastName: 'Mensah', ...user } as never, roles: null, menu });
  render(<MemoryRouter><UserMenu /></MemoryRouter>);
  await userEvent.click(screen.getByRole('button', { name: 'Account menu' }));
};

describe('account menu', () => {
  it('shows the display name when there is one, else the first and last name', async () => {
    await open({ role: 'admin', displayName: 'Auntie Ama' }, ['settings']);
    expect(screen.getByText('Auntie Ama')).toBeInTheDocument();
  });

  it('falls back to first and last name without a display name', async () => {
    await open({ role: 'admin', displayName: null }, ['settings']);
    expect(screen.getByText('Ama Mensah')).toBeInTheDocument();
  });

  it.each([
    ['admin', ['settings'], '/settings'],
    ['manager', ['orders'], '/account'],
    ['sales_rep', [], '/rep/account'],
    ['delivery_agent', [], '/m/settings'],
  ])('%s: Profile and Security open %s', async (role, menu, base) => {
    await open({ role }, menu as string[]);
    expect(screen.getByRole('menuitem', { name: 'Profile' })).toHaveAttribute('href', `${base}?tab=profile`);
    expect(screen.getByRole('menuitem', { name: 'Security' })).toHaveAttribute('href', `${base}?tab=security`);
  });
});
