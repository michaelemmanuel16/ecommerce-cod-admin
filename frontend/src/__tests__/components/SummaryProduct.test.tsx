import React from 'react';
import { describe, it, expect } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { SummaryProduct } from '../../components/public/OrderSummary';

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
