import { z } from 'zod';
import { defineTool, registerToolDef, ToolContext } from './registry';
import type { AuditTrace } from './registry';
import { AppError } from '../middleware/errorHandler';
import { LevelView, levelView } from '../services/stockService';
import { ADJUST_REASONS, CreateTransferInput, RETURN_REASONS, adjustStock, assertTransferRoute, createTransfer } from '../services/transferService';
import { idField, QUANTITY_MAX, requesterOf } from './shared';
import { words } from './previewText';

/**
 * M12-T05: the three stock write tools. Destructive: stock moves are hard to undo, so they always wait for a confirm.
 * They call the M4 transfer service the /api/inventory routes use. The preview shows the old and the new quantity at each
 * location; the stale key is the quantity at the locations the change touches.
 *
 * Negative stock: the app route does not let these moves take a level below 0 (a transfer is refused with "Only N available",
 * an adjustment cannot set a negative number). The preview refuses the same way. The stock_gap Finding is raised only when an
 * order is delivered from a holder that has too few units (stockService.fulfilOrder), not by these tools.
 */

const note = z.string().trim().max(500).optional();

const shown = (v: LevelView) => ({ locationId: v.locationId, location: v.locationName, productId: v.productId, product: v.productName });
const quantityOf = (views: LevelView[]) => views.map((v) => ({ ...shown(v), quantity: v.onHand }));
/** What the stale key holds: the quantity at each location the change touches. */
const staleOf = (views: LevelView[]) => views.map((v) => ({ locationId: v.locationId, productId: v.productId, onHand: v.onHand }));

/** One level view for a location and a product. */
const viewOne = (locationId: number, productId: number) => levelView([{ locationId, productId }]);

registerToolDef(defineTool({
  name: 'stock_adjust',
  description:
    'Set the on-hand quantity of one product at one stock location to a counted number (writes one adjustment movement). Input: locationId, productId, ' +
    `newQuantity (whole number, 0 or more), reason (${ADJUST_REASONS.join(', ')}), note (required when the reason is other). Use it to correct a count, not to move stock between locations.`,
  input: z.object({ locationId: idField, productId: idField, newQuantity: z.number().int().min(0).max(QUANTITY_MAX), reason: z.enum(ADJUST_REASONS), note }),
  kind: 'write',
  destructive: true,
  preview: async (input) => {
    if (input.reason === 'other' && !input.note) throw new AppError('A note is required when the reason is Other', 400);
    const [view] = await viewOne(input.locationId, input.productId);
    if (view.locationType === 'in_transit') throw new AppError('The in-transit location holds no stock to adjust', 400);
    if (view.onHand === input.newQuantity) throw new AppError('No change', 400);
    return {
      summary: `Set the stock of ${view.productName} at ${view.locationName} from ${view.onHand} to ${input.newQuantity}. Reason: ${words(input.reason)}.`,
      before: quantityOf([view]),
      after: [{ ...shown(view), quantity: input.newQuantity }],
    };
  },
  staleKey: async (input) => staleOf(await viewOne(input.locationId, input.productId)),
  handler: async (input, ctx, trace) => {
    trace.before = quantityOf(await viewOne(input.locationId, input.productId));
    const result = await adjustStock(requesterOf(ctx), input);
    trace.after = quantityOf(await viewOne(input.locationId, input.productId));
    trace.resourceId = String(result.movement.id);
    return { movementId: result.movement.id, previousQuantity: result.previousQuantity, newQuantity: result.newQuantity, ...('warning' in result ? { warning: result.warning } : {}) };
  },
}));

const ALLOCATE_FIELDS = {
  productId: idField,
  quantity: z.number().int().positive().max(QUANTITY_MAX),
  fromLocationId: idField,
  toLocationId: idField,
  note,
};

type MoveInput = Omit<CreateTransferInput, 'reason'> & { reason?: (typeof RETURN_REASONS)[number] };

const endsOf = (input: MoveInput) => levelView([
  { locationId: input.fromLocationId, productId: input.productId },
  { locationId: input.toLocationId, productId: input.productId },
]);

/** The same rules the route runs (route type rules, units at the source), with nothing written. */
async function previewMove(input: MoveInput) {
  if (input.fromLocationId === input.toLocationId) throw new AppError('Cannot transfer to the same location', 400);
  const [from, to] = await endsOf(input);
  const asRoute = (v: LevelView) => ({ name: v.locationName, type: v.locationType, isActive: v.locationActive, user: v.holderActive === null ? null : { isActive: v.holderActive } });
  assertTransferRoute(input.type, asRoute(from), asRoute(to));
  if (from.onHand < input.quantity) throw new AppError(`Only ${Math.max(from.onHand, 0)} available at ${from.locationName}`, 400);
  return {
    summary: `Move ${input.quantity} ${from.productName} from ${from.locationName} (${from.onHand} to ${from.onHand - input.quantity}) to ${to.locationName}. ` +
      `The units wait in transit until ${to.locationName} confirms them (${to.locationName} stays at ${to.onHand} until then).`,
    before: quantityOf([from, to]),
    after: [
      { ...shown(from), quantity: from.onHand - input.quantity },
      { ...shown(to), quantity: to.onHand, inTransit: input.quantity },
    ],
  };
}

async function runMove(input: MoveInput, ctx: ToolContext, trace: AuditTrace) {
  trace.before = quantityOf(await endsOf(input));
  const transfer = await createTransfer(requesterOf(ctx), input);
  trace.after = quantityOf(await endsOf(input));
  trace.resourceId = String(transfer.id);
  return { transferId: transfer.id, status: transfer.status, type: input.type, quantity: transfer.quantity, fromLocationId: input.fromLocationId, toLocationId: input.toLocationId };
}

registerToolDef(defineTool({
  name: 'stock_transfer',
  description:
    'Move stock between delivery agents (type agent_transfer, the default) or return it from an agent or 3PL to a store (type return_to_warehouse). The source level goes down at once; ' +
    'the units wait in transit until the receiver confirms them. Input: productId, quantity, fromLocationId, toLocationId, optional type, reason (for a return: ' +
    `${RETURN_REASONS.join(', ')}) and note. A move from a store or 3PL to an agent is stock_allocate.`,
  input: z.object({ ...ALLOCATE_FIELDS, reason: z.enum(RETURN_REASONS).optional(), type: z.enum(['agent_transfer', 'return_to_warehouse']).default('agent_transfer') }),
  kind: 'write',
  destructive: true,
  preview: previewMove,
  staleKey: async (input) => staleOf(await endsOf(input)),
  handler: runMove,
}));

registerToolDef(defineTool({
  name: 'stock_allocate',
  description:
    'Allocate stock from a store or a 3PL to a delivery agent. The store level goes down at once; the units wait in transit until the agent confirms them. ' +
    'Input: productId, quantity, fromLocationId (a store or 3PL), toLocationId, optional note.',
  input: z.object(ALLOCATE_FIELDS),
  kind: 'write',
  destructive: true,
  preview: (input) => previewMove({ ...input, type: 'allocation' }),
  staleKey: async (input) => staleOf(await endsOf({ ...input, type: 'allocation' })),
  handler: (input, ctx, trace) => runMove({ ...input, type: 'allocation' }, ctx, trace),
}));
