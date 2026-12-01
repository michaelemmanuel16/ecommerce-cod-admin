import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { AddOnSelector } from '../../components/public/AddOnSelector';

const addon = (over: Record<string, unknown>) =>
  ({ id: 1, name: 'Bonus Stickers', price: 30, isPopular: false, items: { quantity: 1 }, ...over }) as any;

const show = (upsells: any[], currency = 'GHS') =>
  render(<AddOnSelector upsells={upsells} selectedAddons={new Set()} currency={currency} onToggleAddon={vi.fn()} />);

describe('AddOnSelector discount', () => {
  it('a 50% add-on shows the struck original price, the new price and "50% off"', () => {
    show([addon({ price: 30, originalPrice: 60, discountType: 'percentage', discountValue: 50 })]);
    expect(screen.getByTestId('addon-original-price')).toHaveTextContent('GH₵60');
    expect(screen.getByTestId('addon-original-price')).toHaveClass('line-through');
    expect(screen.getByText('GH₵30')).toBeInTheDocument();
    expect(screen.getByTestId('addon-saving')).toHaveTextContent('50% off');
  });

  it('a fixed discount shows the amount off in the form currency', () => {
    show([addon({ price: 40, originalPrice: 60, discountType: 'fixed', discountValue: 20 })]);
    expect(screen.getByTestId('addon-saving')).toHaveTextContent('GH₵20 off');
  });

  it('an add-on with no discount shows no struck price and no label', () => {
    show([addon({ price: 30, originalPrice: null, discountType: 'none', discountValue: 0 })]);
    expect(screen.queryByTestId('addon-original-price')).toBeNull();
    expect(screen.queryByTestId('addon-saving')).toBeNull();
    expect(screen.getByText('GH₵30')).toBeInTheDocument();
  });
});
