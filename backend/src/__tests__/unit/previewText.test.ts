/**
 * M12-T15 (B1): plain preview text. A table over every write tool of the registry (not the four that settle an AiAction): the raw
 * before and after of its preview becomes words, with no id, no empty value, no source or subject type, and the money with the currency sign.
 * The integration tests of each tool run the real preview through the same rules (helpers/plainPreview.ts).
 */
import { describe, it, expect } from '@jest/globals';
import { listTools } from '../../tools/registry';
import '../../tools';
import { MoneyFormat, plainPreview, words, andList } from '../../tools/previewText';
import { cardTexts } from '../integration/helpers/plainPreview';

const fmt: MoneyFormat = (amount, currency = 'GHS') =>
  new Intl.NumberFormat('en-US', { style: 'currency', currency, currencyDisplay: 'narrowSymbol', ...(Number.isInteger(Number(amount)) ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {}) }).format(Number(amount));

const CAMEL = /\b[a-z]+[A-Z][A-Za-z]*\b/;
const SNAKE = /\b[a-z]+_[a-z_]+\b/;

// The raw preview each write tool builds (before and after as the tool's preview returns them), with the words an owner must see.
const RAW: Record<string, { before?: unknown; after?: unknown; shows: string[] }> = {
  comment_add: { after: { comment: 'Call back', parentId: null }, shows: ['Comment: Call back'] },
  reminder_create: { after: { assignedTo: 'Ama Mensah', dueAt: '2 Dec 2026, 09:00', note: 'Call' }, shows: ['Assigned to: Ama Mensah'] },
  expense_add: { after: { category: 'Packaging', amount: '12.50', description: 'Tape', expenseDate: '2026-11-29', paidFrom: null }, shows: ['Amount: GH₵12.50'] },
  stock_adjust: {
    before: [{ locationId: 4, location: 'Main store', productId: 1, product: 'Copybook', quantity: 12 }],
    after: [{ locationId: 4, location: 'Main store', productId: 1, product: 'Copybook', quantity: 5 }],
    shows: ['12 Copybook at Main store'],
  },
  stock_transfer: {
    before: [{ locationId: 4, location: 'Kofi', productId: 1, product: 'Copybook', quantity: 12 }],
    after: [{ locationId: 4, location: 'Kofi', productId: 1, product: 'Copybook', quantity: 8, inTransit: 4 }],
    shows: ['8 Copybook at Kofi, 4 in transit'],
  },
  stock_allocate: {
    before: [{ locationId: 4, location: 'Store', productId: 1, product: 'Copybook', quantity: 50 }],
    after: [{ locationId: 4, location: 'Store', productId: 1, product: 'Copybook', quantity: 40 }],
    shows: ['40 Copybook at Store'],
  },
  order_update: { before: { notes: 'a', totalAmount: '100.00' }, after: { notes: 'b', totalAmount: '200' }, shows: ['Total amount: GH₵200'] },
  order_assign: { before: { customerRep: null, deliveryAgent: { id: 3, name: 'Kofi' } }, after: { customerRep: { id: 2, name: 'Ama' }, deliveryAgent: { id: 3, name: 'Kofi' } }, shows: ['Customer rep: Ama'] },
  orders_update_status: {
    before: { status: 'pending_confirmation' },
    after: { status: 'delivered', accounting: { revenue: 'post', amount: '100.00', stock: 'out' }, deliveryDate: null, runWorkflows: true },
    shows: ['Status: Delivered', 'Run workflows: Yes'],
  },
  partner_payout_record: {
    before: { matchedOrdersOpenCash: '200.00' },
    after: { partnerId: 5, reference: 'PV-1', payoutAmount: '200.00', matchedLines: [{ orderId: 1 }], unmatchedLines: [{ externalOrderRef: 'x' }], matchedNet: '200.00', heldAsUnapplied: '0.00' },
    shows: ['Payout amount: GH₵200', 'Matched lines: 1'],
  },
  partner_payout_line_link: {
    before: { payoutStatus: 'lines to check', heldAsUnapplied: '175.00', deliveryFee: '25.00' },
    after: { payoutStatus: 'matched', heldAsUnapplied: '0.00', deliveryFee: '35.00', appliedToOrder: '165.00', orderLeftUnpaid: '0.00', linesStillToCheck: 0 },
    shows: ['Applied to order: GH₵165', 'Delivery fee: GH₵35', 'Payout status: matched'],
  },
  shipment_create: { after: { product: 'Copybook', quantity: 300, totalCost: '8700.00', landedCostPerUnit: '29.00' }, shows: ['Total cost: GH₵8,700'] },
  shipment_receive: { before: { status: 'pending', shipped: 300 }, after: { status: 'received', counted: 288, locationId: 2, claimAmount: '324.00' }, shows: ['Claim amount: GH₵324'] },
  collection_verify: { before: { status: 'draft', cashHeld: '400.00' }, after: { status: 'reconciled', cashHeld: '200.00', amount: '200.00', partnerId: 5, orderId: 9 }, shows: ['Cash held: GH₵200'] },
  deposit_create: { before: { cashHeld: '400.00' }, after: { partnerId: 5, amount: '300.00', referenceNumber: 'DEP-1', status: 'verified', excess: '0.00' }, shows: ['Amount: GH₵300'] },
};

describe('plainPreview: every write tool', () => {
  it('has a row for every write tool of the registry that changes business data, and no row for a tool that is gone', () => {
    const writes = listTools().filter((t) => t.kind === 'write' && !t.settles).map((t) => t.name).sort();
    expect(Object.keys(RAW).sort()).toEqual(writes);
  });

  it.each(Object.entries(RAW))('%s: no code word, no id label, no empty value, money with the sign', (tool, raw) => {
    const out = plainPreview({ summary: 'x', before: raw.before, after: raw.after }, fmt);
    const texts = cardTexts({ summary: '', before: out.before, after: out.after });
    for (const t of texts) {
      expect(CAMEL.test(t)).toBe(false);
      expect(SNAKE.test(t)).toBe(false);
      expect(/\bids?\s*:/i.test(t)).toBe(false);
      expect(/(^|[:,]\s*)-\s*($|,)/.test(t)).toBe(false);
    }
    expect(JSON.stringify([out.before, out.after])).not.toMatch(/"(source|subjectType|subjectId|[a-zA-Z]+Id)"|":null|":""/);
    for (const text of raw.shows) expect(texts).toContain(text);
  });

  it('keeps the summary as the tool wrote it and drops a side with nothing to show', () => {
    expect(plainPreview({ summary: 'Add it.', before: {}, after: { source: 'ai', parentId: null } }, fmt)).toEqual({ summary: 'Add it.', before: undefined, after: undefined });
  });

  it('words and andList', () => {
    expect(words('found_extra_stock')).toBe('found extra stock');
    expect(words('totalAmount')).toBe('total amount');
    expect(andList(['the notes', 'the total'])).toBe('the notes and the total');
    expect(andList(['a', 'b', 'c'])).toBe('a, b and c');
  });
});
