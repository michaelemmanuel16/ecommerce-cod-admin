import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen, act } from '@testing-library/react';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { MobileGate } from '../../components/shell/MobileGate';
import { useAuthStore } from '../../stores/authStore';

const AGENT = { id: 1, role: 'delivery_agent', firstName: 'T', lastName: 'U', isPlatformAdmin: false } as never;

function renderGate() {
  return render(
    <MemoryRouter initialEntries={['/m']}>
      <Routes>
        <Route path="/m" element={<MobileGate><div>MOBILE PAGE</div></MobileGate>} />
        <Route path="/" element={<div>HOME PAGE</div>} />
        <Route path="/login" element={<div>LOGIN PAGE</div>} />
      </Routes>
    </MemoryRouter>,
  );
}

describe('MobileGate', () => {
  beforeEach(() => {
    useAuthStore.setState({ user: null, menu: null, homeRoute: null, isAuthenticated: false });
  });

  it('waits while the menu is not in, without redirecting, then opens /m', () => {
    useAuthStore.setState({ user: AGENT, menu: null, homeRoute: null, isAuthenticated: true });
    renderGate();
    expect(screen.getByLabelText('Loading')).toBeTruthy();
    expect(screen.queryByText('HOME PAGE')).toBeNull();

    act(() => { useAuthStore.setState({ menu: ['inbox', 'orders', 'settings'], homeRoute: '/' }); });
    expect(screen.getByText('MOBILE PAGE')).toBeTruthy();
  });

  it('sends a person whose menu has no agent stock to the home page once the menu is in', () => {
    useAuthStore.setState({ user: { ...(AGENT as object), role: 'sales_rep' } as never, menu: ['inbox', 'orders'], homeRoute: '/', isAuthenticated: true });
    renderGate();
    expect(screen.getByText('HOME PAGE')).toBeTruthy();
  });

  it('sends a signed-out person to the login page', () => {
    renderGate();
    expect(screen.getByText('LOGIN PAGE')).toBeTruthy();
  });
});
