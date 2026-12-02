/**
 * Names for the ends of an inventory transfer. Old rows (before stock locations) hold the agent but no location, so the
 * history and the CSV export name the end from the agent, or the store for an allocation with no sender.
 */
export const LEGACY_ENDS = {
  fromAgent: { select: { firstName: true, lastName: true } },
  toAgent: { select: { firstName: true, lastName: true } },
} as const;

type Person = { firstName: string; lastName: string } | null;
const personName = (p: Person) => (p ? [p.firstName, p.lastName].filter(Boolean).join(' ') || null : null);

/** The name of one end when the row has no location: the agent, or "Store stock" for an allocation with no sender. */
export function legacyEndNames(t: { transferType: string; fromLocation: unknown; toLocation: unknown; fromAgent: Person; toAgent: Person }) {
  return {
    fromName: t.fromLocation ? null : personName(t.fromAgent) ?? (t.transferType === 'allocation' ? 'Store stock' : null),
    toName: t.toLocation ? null : personName(t.toAgent),
  };
}
