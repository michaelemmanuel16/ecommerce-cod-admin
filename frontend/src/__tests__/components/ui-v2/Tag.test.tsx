import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import { Tag } from '../../../components/ui-v2';

describe('ui-v2 Tag', () => {
  it('renders the text with the .tag class, neutral by default', () => {
    render(<Tag>Pending</Tag>);
    expect(screen.getByText('Pending')).toHaveClass('tag', 'n');
  });
  it.each(['ok', 'bad', 'warn', 'v', 'n'] as const)('tone %s adds its class', (tone) => {
    render(<Tag tone={tone}>x-{tone}</Tag>);
    expect(screen.getByText(`x-${tone}`)).toHaveClass('tag', tone);
  });
  it('dot makes it a small coloured dot with plain text, and is off by default', () => {
    render(<Tag tone="bad" dot>Failed</Tag>);
    expect(screen.getByText('Failed')).toHaveClass('tag', 'bad', 'dot');
    render(<Tag tone="ok">Plain</Tag>);
    expect(screen.getByText('Plain')).not.toHaveClass('dot');
  });
});
