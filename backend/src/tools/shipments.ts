import { z } from 'zod';
import { defineTool, registerToolDef } from './registry';
import { AppError } from '../middleware/errorHandler';
import * as Money from '../utils/money';
import * as shipments from '../services/shipmentService';
import { COUNT_SOURCES } from '../services/stockCountService';
import { moneyFormatter } from './previewText';
import { fxRateField, idField, moneyField, QUANTITY_MAX, requesterOf } from './shared';

/**
 * M12-T06: shipment write tools. They call the shipment service the /api/shipments routes call (cost, landed cost, stock receipt, ledger entry,
 * supplier claim), so an agent's shipment is booked as a person's is. Permission cell: products:update_stock, as the routes.
 */

type ShipmentPlan = ReturnType<typeof shipments.previewShipment>;
/** The dry run for one input object: the gate asks the preview and the stale key for the same input, so they share one run. A confirm parses a new input and runs again. */
const plans = new WeakMap<object, ShipmentPlan>();
const planOf = (input: Parameters<typeof shipments.previewShipment>[0]): ShipmentPlan => {
  let plan = plans.get(input);
  if (!plan) plans.set(input, (plan = shipments.previewShipment(input)));
  return plan;
};

const currencyField = z.string().trim().regex(/^[A-Za-z]{3}$/, 'currency must be a 3-letter currency code');

registerToolDef(defineTool({
  name: 'shipment_create',
  description: 'Record an incoming shipment of one product from one supplier (status pending, no stock moves yet). Input: productId, quantity (units shipped), optional unitCost, shippingCost, customsDuties, otherCosts (all in the shipment currency), currency (3-letter code, default the store currency), fxRate (store currency per 1 unit of the shipment currency; needed when no stored rate exists), supplier, notes, expectedArrivalDate (YYYY-MM-DD). The landed cost per unit is worked out when the shipment is received. Use shipment_receive when the goods arrive.',
  input: z.object({
    productId: idField,
    quantity: z.number().int().min(1).max(QUANTITY_MAX),
    unitCost: moneyField.optional(),
    shippingCost: moneyField.optional(),
    customsDuties: moneyField.optional(),
    otherCosts: moneyField.optional(),
    currency: currencyField.optional(),
    fxRate: fxRateField.optional(),
    supplier: z.string().trim().max(200).optional(),
    notes: z.string().trim().max(1000).optional(),
    expectedArrivalDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'expectedArrivalDate must be YYYY-MM-DD').optional(),
  }),
  kind: 'write',
  preview: async (input) => {
    const p = await planOf(input);
    const fmt = await moneyFormatter();
    const foreign = p.currency !== p.storeCurrency;
    return {
      summary: `Add a pending shipment of ${p.quantity} x ${p.productName}: total ${fmt(p.totalCost, p.currency)}${foreign ? ` (${fmt(p.totalCostStore, p.storeCurrency)})` : ''}, about ${fmt(p.landedCostPerUnit, p.storeCurrency)} a unit if all arrive. No stock moves until it is received.`,
      // The owner reads the product, the count and the cost; a cost in another currency carries its own code
      after: {
        product: p.productName, quantity: p.quantity,
        totalCost: foreign ? fmt(p.totalCost, p.currency) : p.totalCost,
        totalCostStore: foreign ? p.totalCostStore : undefined,
        landedCostPerUnit: p.landedCostPerUnit,
      },
    };
  },
  // A create-type tool compares its target: the product the shipment is for, and what its cost in store currency depends on (the currency and rate).
  staleKey: async (input) => {
    const p = await planOf(input);
    return { productId: p.productId, productName: p.productName, currency: p.currency, totalCostStore: p.totalCostStore };
  },
  handler: async (input, ctx, trace) => {
    const row = await shipments.createShipment(requesterOf(ctx), input);
    trace.resourceId = String(row.id);
    trace.after = { id: row.id, status: row.status, productId: row.productId, quantity: row.quantity, totalCost: Money.toApi(row.totalCost) };
    return {
      created: true,
      shipmentId: row.id,
      status: row.status,
      product: row.product?.name ?? null,
      quantity: row.quantity,
      currency: row.currency,
      totalCost: Money.toApi(row.totalCost),
      totalCostStore: Money.toApi(row.totalCostStore),
      landedCostPerUnit: row.landedCostPerUnit ? Money.toApi(row.landedCostPerUnit) : null,
    };
  },
}));

const receiveInput = z.object({
  shipmentId: idField,
  locationId: idField,
  receivedAt: z.string().trim().min(1),
  quantityCounted: z.number().int().min(0).max(QUANTITY_MAX),
  countSource: z.enum(COUNT_SOURCES as unknown as [string, ...string[]]),
  note: z.string().trim().max(500).optional(),
  fxRate: fxRateField.optional(),
});

/** The values a receive depends on: whether it is still pending, and the figures the landed cost comes from. */
const stateOf = async (shipmentId: number) => {
  const s = await shipments.getShipment(shipmentId);
  return { status: s.status, quantity: s.quantity, totalCost: Money.toApi(s.totalCost), currency: s.currency };
};

registerToolDef(defineTool({
  name: 'shipment_receive',
  description: 'Receive a pending shipment into a stock location. Moves the counted units into stock, works out the landed cost per counted unit (total cost in store currency / units counted, so short units raise it), updates the product cost (weighted average), posts one ledger entry for the full total and opens a supplier claim for the short units. Input: shipmentId, locationId (an own store, 3PL or agent location), receivedAt (YYYY-MM-DD, not in the future), quantityCounted (0 up to the units shipped), countSource (own_count, three_pl_dashboard or agent_count), optional note and fxRate. Idempotent: a shipment that is already received is not changed and the answer says so.',
  input: receiveInput,
  kind: 'write',
  // Moves stock and posts the ledger: always "Needs confirm" for roles other than Admin agents, which always propose.
  destructive: true,
  preview: async (input) => {
    const current = await shipments.getShipment(input.shipmentId);
    if (current.status !== 'pending') {
      return {
        summary: `Shipment ${input.shipmentId} is already ${current.status}. Nothing will change.`,
        before: { status: current.status },
        after: { status: current.status },
      };
    }
    const p = await shipments.previewReceive(input.shipmentId, input as shipments.ReceiveInput);
    const fmt = await moneyFormatter();
    const claim = p.short > 0 ? ` ${p.short} short: supplier claim ${fmt(p.claimAmount, p.storeCurrency)}.` : '';
    return {
      summary: `Receive ${p.counted} of ${p.shipped} ${p.productName} into ${p.locationName}. Landed cost ${p.landedCostPerUnit ? fmt(p.landedCostPerUnit, p.storeCurrency) : 'none'} per counted unit (total ${fmt(p.totalCostStore, p.storeCurrency)} / ${p.counted}).${claim}`,
      before: { status: current.status, shipped: p.shipped },
      after: { status: 'received', counted: p.counted, short: p.short, landedCostPerUnit: p.landedCostPerUnit, totalCostStore: p.totalCostStore, claimAmount: p.claimAmount, locationId: p.locationId },
    };
  },
  staleKey: (input) => stateOf(input.shipmentId),
  handler: async (input, ctx, trace) => {
    const before = await stateOf(input.shipmentId);
    trace.resourceId = String(input.shipmentId);
    trace.before = before;
    const unchanged = (status: string) => {
      trace.after = { status };
      return { received: false, shipmentId: input.shipmentId, status, message: `Shipment ${input.shipmentId} is already ${status}; no change made.` };
    };
    if (before.status !== 'pending') return unchanged(before.status);

    let row;
    try {
      row = await shipments.receiveShipment(requesterOf(ctx), input.shipmentId, input as shipments.ReceiveInput);
    } catch (err) {
      // Two receives at once: the service locks the row, the loser finds it received. Same answer as a second call.
      if (err instanceof AppError && err.statusCode === 409 && err.message.startsWith('This shipment is already')) {
        return unchanged((await shipments.getShipment(input.shipmentId)).status);
      }
      throw err;
    }
    trace.after = {
      status: row.status, quantityCounted: row.quantityCounted, shortQuantity: row.shortQuantity,
      landedCostPerUnit: row.landedCostPerUnit ? Money.toApi(row.landedCostPerUnit) : null, claimAmount: Money.toApi(row.claimAmount),
    };
    return {
      received: true,
      shipmentId: row.id,
      status: row.status,
      shipped: row.quantity,
      counted: row.quantityCounted,
      short: row.shortQuantity,
      totalCostStore: row.totalCostStore ? Money.toApi(row.totalCostStore) : null,
      landedCostPerUnit: row.landedCostPerUnit ? Money.toApi(row.landedCostPerUnit) : null,
      claimStatus: row.claimStatus,
      claimAmount: Money.toApi(row.claimAmount),
      locationId: row.destinationLocationId,
    };
  },
}));
