import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { buildColumns, type ColumnContext } from '../../pages/orders/columns';
import { row } from '../fixtures/ordersList';

const dateColumn = (basis: ColumnContext['basis']) => {
  const ctx: ColumnContext = { selected: new Set(), rows: [], onToggleRow: () => undefined, onToggleAll: () => undefined, widthOf: () => 120, setWidth: () => undefined, hidden: [], basis };
  return buildColumns(ctx).find((c) => c.key === 'date')!;
};

describe('Orders Date column follows the date basis', () => {
  it('created basis shows the order date', () => {
    render(<div data-testid="d">{dateColumn('created').render(row(1, { closedAt: null }))}</div>);
    expect(screen.getByTestId('d')).toHaveTextContent('17 Oct');
  });

  it('delivery basis shows the closed date, and a dash (not the order date) when there is none', () => {
    const col = dateColumn('delivery');
    render(<div>
      <span data-testid="a">{col.render(row(2, { closedAt: '2026-10-20T09:00:00.000Z' }))}</span>
      <span data-testid="b">{col.render(row(3, { closedAt: null }))}</span>
    </div>);
    expect(screen.getByTestId('a')).toHaveTextContent('20 Oct');
    expect(screen.getByTestId('b')).toHaveTextContent(/^—$/);
  });

  it('closing bases say the list is ordered by order date; created basis does not', () => {
    render(<div>
      <span data-testid='c'>{dateColumn('closed').header}</span>
      <span data-testid='d'>{dateColumn('delivery').header}</span>
      <span data-testid='o'>{dateColumn('created').header}</span>
    </div>);
    expect(screen.getByTestId('c')).toHaveTextContent(/Closed date.*listed by order date/);
    expect(screen.getByTestId('d')).toHaveTextContent(/Delivery date.*listed by order date/);
    expect(screen.getByTestId('o')).not.toHaveTextContent(/listed by order date/);
  });
});
