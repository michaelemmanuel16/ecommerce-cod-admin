import { TransferStatus, TransferType } from '@prisma/client';
import { fullName } from '../utils/nameUtils';
import { transferBatches, type TransferFilters } from './inventoryReadService';
import { legacyEndNames } from '../utils/transferEnds';
import { FORMULA_START } from './exportStream';
import { auditService } from './auditService';

const COLUMNS = ['Date', 'Type', 'From', 'To', 'Product', 'SKU', 'Quantity', 'Status', 'Counted', 'Reason', 'Order', 'Started by', 'Note'] as const;
const STATUS: Record<TransferStatus, string> = { in_transit: 'In transit', received: 'Received', disputed: 'Received short', cancelled: 'Cancelled' };
/** The status word of the table: an order fulfilment that is done left the holder, so it reads "Sent out", not "Received". */
const statusText = (t: Pick<Row, 'status' | 'transferType' | 'quantity' | 'receivedQuantity'>): string => {
  const isShort = t.receivedQuantity !== null && t.receivedQuantity < t.quantity;
  return t.status === 'received' && t.transferType === 'order_fulfillment' && !isShort ? 'Sent out' : STATUS[t.status];
};
const SOLO: TransferType[] = ['adjustment', 'count_adjustment'];

/** "short_in_package" -> "Short in package" */
const humanize = (v: string): string => (v.charAt(0).toUpperCase() + v.slice(1)).replace(/_/g, ' ');

/** A text cell: always quoted, with a leading = + - @ (or tab / return) defused so a spreadsheet never runs it as a formula. */
function csvText(value: string): string {
  const safe = FORMULA_START.test(value) ? `'${value}` : value;
  return `"${safe.replace(/"/g, '""')}"`;
}

interface Row {
  createdAt: Date; transferType: TransferType; status: TransferStatus; quantity: number; receivedQuantity: number | null;
  reason: string | null; orderId: number | null; notes: string | null;
  product: { name: string; sku: string };
  fromLocation: { name: string } | null; toLocation: { name: string } | null;
  fromAgent: { firstName: string; lastName: string } | null; toAgent: { firstName: string; lastName: string } | null;
  createdBy: { firstName: string; lastName: string };
}

function line(t: Row): string {
  // The same names as the table: an old row with no location names its agent (or the store for an allocation)
  const ends = legacyEndNames(t);
  const from = t.fromLocation?.name ?? ends.fromName ?? (t.transferType === 'receipt' ? 'Supplier' : '');
  const to = t.toLocation?.name ?? ends.toName ?? (t.transferType === 'order_fulfillment' ? 'Customer' : '');
  // An adjustment out of a place is a negative number; every other move is the unsigned quantity
  const quantity = SOLO.includes(t.transferType) && t.fromLocation && !t.toLocation ? -t.quantity : t.quantity;
  return [
    csvText(t.createdAt.toISOString()), csvText(humanize(t.transferType)), csvText(from), csvText(to), csvText(t.product.name), csvText(t.product.sku),
    String(quantity), csvText(statusText(t)), t.receivedQuantity === null ? '' : String(t.receivedQuantity),
    csvText(t.reason ? humanize(t.reason) : ''), t.orderId === null ? '' : String(t.orderId),
    csvText(fullName(t.createdBy)), csvText(t.notes ?? ''),
  ].join(',');
}

/** The moves the filters match as CSV, built once, with one audit row for the export (F-659). */
export async function exportTransfers(actor: { id: number }, filters: Omit<TransferFilters, 'page' | 'limit'>): Promise<string> {
  const lines: string[] = [COLUMNS.join(',')];
  for await (const batch of transferBatches(filters)) for (const t of batch) lines.push(line(t));
  const { includeCounts: _c, scopeLocationId: _s, ...shown } = filters;
  await auditService.record({
    actorId: actor.id, actorKind: 'person', channel: 'app', action: 'export', resource: 'inventory_transfer',
    metadata: { rows: lines.length - 1, filters: shown },
  });
  return lines.join('\r\n');
}
