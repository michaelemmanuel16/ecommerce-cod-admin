import { describe, it, expect, afterEach } from '@jest/globals';
import { buildImageKey, uploadKindOf } from '../../config/r2';
import { isUploadedFileUrl } from '../../utils/uploadedFileUrl';

describe('upload folders', () => {
  const prev = process.env.R2_PUBLIC_URL;
  afterEach(() => {
    if (prev === undefined) delete process.env.R2_PUBLIC_URL;
    else process.env.R2_PUBLIC_URL = prev;
  });

  it('product images stay under products/<tenant>/', () => {
    expect(buildImageKey('Hero Shot.PNG', 't1')).toMatch(/^products\/t1\/hero-shot-\d+-\d+\.PNG$/);
    expect(buildImageKey('a.png', null)).toMatch(/^products\/shared\//);
  });

  it('proofs, deposit slips and receipts get their own folder per tenant', () => {
    expect(buildImageKey('slip.jpg', 't1', 'deposits')).toMatch(/^deposits\/t1\/slip-\d+-\d+\.jpg$/);
    expect(buildImageKey('p.jpg', 't1', 'proofs')).toMatch(/^proofs\/t1\//);
    expect(buildImageKey('r.pdf', 't1', 'receipts')).toMatch(/^receipts\/t1\//);
  });

  it('only the three kinds are read; anything else is a product image', () => {
    expect(uploadKindOf('deposits')).toBe('deposits');
    expect(uploadKindOf('../etc')).toBeUndefined();
    expect(uploadKindOf('products')).toBeUndefined();
    expect(uploadKindOf(undefined)).toBeUndefined();
  });

  it('isUploadedFileUrl accepts a link in each new folder', () => {
    process.env.R2_PUBLIC_URL = 'https://img.test';
    for (const k of ['proofs', 'deposits', 'receipts']) {
      expect(isUploadedFileUrl(`https://img.test/${k}/t1/x-1-2.jpg`)).toBe(true);
    }
  });
});
