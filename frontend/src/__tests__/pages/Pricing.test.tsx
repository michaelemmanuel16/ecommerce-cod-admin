import { describe, it, expect } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { Pricing } from '../../pages/Pricing';

const renderTable = () => {
  render(<MemoryRouter><Pricing /></MemoryRouter>);
  return within(screen.getByRole('table'));
};
const cells = (table: ReturnType<typeof renderTable>, label: string) =>
  within(table.getByRole('rowheader', { name: label }).closest('tr')!).getAllByRole('cell').map((c) => c.textContent);

describe('Pricing page', () => {
  it('shows the four plans with the approved prices, Growth recommended', () => {
    const heads = renderTable().getAllByRole('columnheader').filter((h) => h.getAttribute('scope') === 'col').map((h) => h.textContent);
    expect(heads).toHaveLength(4);
    expect(heads[0]).toMatch(/^Starter₦15,000 a month/);
    expect(heads[1]).toMatch(/^GrowthRecommended₦30,000 a month/);
    expect(heads[2]).toMatch(/^Scale₦65,000 a month/);
    expect(heads[3]).toMatch(/^EnterpriseLet's talk/);
  });

  it('starts the trial from each paid plan, and sends Enterprise to sales', () => {
    const table = renderTable();
    for (const [label, name] of [['Starter', 'starter'], ['Growth', 'growth'], ['Scale', 'scale']]) {
      expect(table.getByRole('link', { name: `Start free trial of ${label}` })).toHaveAttribute('href', `/register?plan=${name}`);
    }
    expect(table.getByRole('link', { name: 'Contact sales' })).toHaveAttribute('href', 'mailto:support@codadminpro.com');
  });

  it('shows the approved limits and features', () => {
    const table = renderTable();
    expect(cells(table, 'Orders a month')).toEqual(['1,500', '5,000', '20,000', 'Unlimited']);
    expect(cells(table, 'Extra 1,000 orders')).toEqual(['₦15,000', '₦12,000', '₦8,000', 'Custom']);
    expect(cells(table, 'Staff')).toEqual(['5', '15', 'Unlimited', 'Unlimited']);
    expect(cells(table, 'WhatsApp')).toEqual(['Add-on ₦5,000', '1 number', '3 numbers', 'Custom']);
    expect(cells(table, 'Bookkeeping')).toEqual(['Not included', 'Included', 'Included', 'Included']);
    expect(cells(table, 'Custom roles and audit log')).toEqual(['Not included', 'Not included', 'Included', 'Included']);
  });

  it('shows the trial, yearly, extra order and payment terms, and no old price', () => {
    renderTable();
    expect(screen.getByText('7 days with full access. No card to start.')).toBeInTheDocument();
    expect(screen.getByText('Pay for 10 months and get 12.')).toBeInTheDocument();
    expect(screen.getByText(/We never block an order/)).toBeInTheDocument();
    expect(screen.getByText('Paystack, by card or bank transfer.')).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/₦10,000|₦20,000/);
  });
});
