import type { ReactNode } from 'react';
import clsx from 'clsx';

export type TileTone = 'pine' | 'mint' | 'coral' | 'gold' | 'violet';

interface TileProps {
  /** Kept so callers compile. The tile shows no icon square any more (unslop, 2026-11-30). */
  icon?: ReactNode;
  /** Kept so callers compile; unused with the icon. */
  tone?: TileTone;
  value: ReactNode;
  label: ReactNode;
  /** Bottom row (.kpi .s): target text on the left, a Tag on the right. */
  footer?: ReactNode;
  /** Row under the footer (.dlt): the change against the previous period. Leave out when there is nothing to compare. */
  delta?: ReactNode;
  className?: string;
}

/** A KPI tile: .card.kpi with the label, one figure and an optional footer row. */
export function Tile({ value, label, footer, delta, className }: TileProps) {
  return (
    <div className={clsx('card kpi', className)}>
      <div className="l">{label}</div>
      <div className="v num">{value}</div>
      {footer && <div className="s">{footer}</div>}
      {delta && <div className="dlt">{delta}</div>}
    </div>
  );
}
