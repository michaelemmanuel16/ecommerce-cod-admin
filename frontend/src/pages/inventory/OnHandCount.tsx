import { count } from '../deliveries/model';

/**
 * An on-hand quantity for display. A holder can go below zero when units left before any stock was allocated to it.
 * The stock records are not changed: the number reads 0 and a small note names the gap, so the owner still sees it.
 */
export function OnHandCount({ value }: { value: number }) {
  if (value >= 0) return <>{count(value)}</>;
  return (
    <>
      0
      <small className="oh-short" style={{ display: 'block', color: 'var(--warn, var(--ink-3))', fontSize: 12, fontWeight: 400 }}>
        Short {count(-value)}
      </small>
    </>
  );
}
