import React from 'react';
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { SummaryProduct, OrderSummary } from '../../components/public/OrderSummary';

vi.mock('../../hooks/useMediaQuery', () => ({ useMediaQuery: () => true }));

describe('SummaryProduct (public checkout)', () => {
  it('shows the image and the name', () => {
    render(<SummaryProduct imageUrl="https://img.test/a.png" name="Magic Groove" />);
    expect(screen.getByTestId('summary-product').querySelector('img')).toHaveAttribute('src', 'https://img.test/a.png');
    expect(screen.getByText('Magic Groove')).toBeInTheDocument();
  });

  it('leaves no empty frame when the image fails to load', () => {
    render(<SummaryProduct imageUrl="https://img.test/missing.png" name="Magic Groove" />);
    fireEvent.error(screen.getByTestId('summary-product').querySelector('img')!);
    expect(screen.queryByTestId('summary-product')).toBeNull();
  });
});

describe('OrderSummary product row on a wide screen (public checkout)', () => {
  const summary = (product?: { imageUrl?: string; name: string }) => render(
    <OrderSummary selectedPackage={null} selectedAddons={[]} currency="GHS" isSubmitting={false} onSubmit={() => {}} product={product} />,
  );

  it('a product with no image leaves no image box', () => {
    summary({ name: 'Magic Groove' });
    expect(screen.queryByTestId('summary-product')).toBeNull();
    expect(document.querySelector('img')).toBeNull();
  });

  it('a product with an empty image address leaves no image box', () => {
    summary({ imageUrl: '', name: 'Magic Groove' });
    expect(screen.queryByTestId('summary-product')).toBeNull();
    expect(document.querySelector('img')).toBeNull();
  });

  it('a broken image removes the whole row, name and frame', () => {
    summary({ imageUrl: 'https://img.test/broken.png', name: 'Magic Groove' });
    fireEvent.error(screen.getByTestId('summary-product').querySelector('img')!);
    expect(screen.queryByTestId('summary-product')).toBeNull();
    expect(document.querySelector('img')).toBeNull();
  });
});
