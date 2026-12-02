import { describe, it, expect, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import { BlockError } from '../../pages/dashboard/blocks/Frame';
import { TOO_MANY_REQUESTS, clearRateLimited, markRateLimited } from '../../services/rateLimitNotice';

describe('a block that failed after a 429', () => {
  beforeEach(() => clearRateLimited());

  it('asks for a pause instead of saying something broke', () => {
    markRateLimited();
    render(<BlockError name="Reports" onRetry={() => undefined} />);
    expect(screen.getByRole('alert')).toHaveTextContent(TOO_MANY_REQUESTS);
    expect(screen.getByRole('alert')).not.toHaveTextContent('Something went wrong');
  });

  it('keeps the old words for any other failure', () => {
    render(<BlockError name="Reports" onRetry={() => undefined} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Something went wrong on our side.');
  });
});
