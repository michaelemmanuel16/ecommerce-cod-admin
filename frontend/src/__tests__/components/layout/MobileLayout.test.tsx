import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Routes, Route } from 'react-router-dom';
import { MobileLayout } from '../../../components/layout/MobileLayout';
import { THEME_KEY } from '../../../utils/theme';

const theme = () => document.documentElement.getAttribute('data-theme');

function renderLayout() {
  return render(
    <MemoryRouter initialEntries={['/m/']}>
      <Routes>
        <Route path="/m" element={<MobileLayout />}><Route index element={<div>HOME</div>} /></Route>
      </Routes>
    </MemoryRouter>,
  );
}

describe('/m theme toggle', () => {
  beforeEach(() => {
    localStorage.clear();
    localStorage.setItem(THEME_KEY, 'light');
    document.documentElement.removeAttribute('data-theme');
  });

  it('flips the same data-theme attribute as the desktop app and saves the choice', async () => {
    renderLayout();
    expect(theme()).toBe('light');
    await userEvent.click(screen.getByRole('button', { name: 'More' }));
    await userEvent.click(screen.getByRole('button', { name: 'Dark mode' }));
    expect(theme()).toBe('dark');
    expect(localStorage.getItem(THEME_KEY)).toBe('dark');
    expect(screen.getByRole('button', { name: 'Light mode' })).toBeInTheDocument();
  });
});
