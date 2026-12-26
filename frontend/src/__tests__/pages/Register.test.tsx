import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { Register } from '../../pages/Register';

const registerTenant = vi.fn();
vi.mock('../../stores/authStore', () => ({ useAuthStore: () => ({ registerTenant, isLoading: false }) }));

const open = (path: string) => render(
  <MemoryRouter initialEntries={[path]}>
    <Routes>
      <Route path="/register" element={<Register />} />
      <Route path="/pricing" element={<p>PRICING PAGE</p>} />
      <Route path="/onboarding" element={<p>ONBOARDING PAGE</p>} />
    </Routes>
  </MemoryRouter>,
);

beforeEach(() => registerTenant.mockReset().mockResolvedValue(undefined));

describe('Trial signup page', () => {
  it.each([['starter', 'Starter', '₦15,000'], ['growth', 'Growth', '₦30,000'], ['scale', 'Scale', '₦65,000']])(
    '?plan=%s names the plan, its price and the free trial', (name, label, price) => {
      open(`/register?plan=${name}`);
      expect(screen.getByRole('heading', { name: 'Start your 7-day free trial' })).toBeInTheDocument();
      expect(screen.getByText(`Full access, no card needed. ${label} is ${price} a month after the trial.`)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Change plan' })).toHaveAttribute('href', '/pricing');
    });

  it.each(['/register', '/register?plan=enterprise', '/register?plan=pro'])('%s goes to the pricing page', async (path) => {
    open(path);
    expect(await screen.findByText('PRICING PAGE')).toBeInTheDocument();
  });

  it('signs up on the chosen plan and goes straight to onboarding', async () => {
    open('/register?plan=starter');
    await userEvent.type(screen.getByLabelText('Company name'), 'Ada Stores');
    await userEvent.type(screen.getByLabelText('Your full name'), 'Ada Obi');
    await userEvent.type(screen.getByLabelText('Email'), 'ada@store.test');
    await userEvent.type(screen.getByLabelText('Password'), 'Passw0rd!test');
    await userEvent.click(screen.getByRole('button', { name: 'Start free trial' }));
    expect(await screen.findByText('ONBOARDING PAGE')).toBeInTheDocument();
    await waitFor(() => expect(registerTenant).toHaveBeenCalledWith({
      companyName: 'Ada Stores', adminName: 'Ada Obi', adminEmail: 'ada@store.test', adminPassword: 'Passw0rd!test', planName: 'starter',
    }));
  });
});
