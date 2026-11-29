import { render, act } from '@testing-library/react';
import toast from 'react-hot-toast';
import { describe, it, expect } from 'vitest';
import { Toast } from '../../../components/ui/Toast';

describe('Toast position', () => {
  it('starts below the top bar so it does not cover its buttons', async () => {
    const { container } = render(<Toast />);
    act(() => { toast.success('Welcome back'); });
    const box = container.querySelector('div[style*="position: fixed"]') as HTMLElement;
    expect(box).not.toBeNull();
    expect(parseInt(box.style.top, 10)).toBeGreaterThanOrEqual(80);
  });
});
