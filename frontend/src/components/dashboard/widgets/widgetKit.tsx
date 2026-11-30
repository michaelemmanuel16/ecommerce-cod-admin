/**
 * Shared pieces of the dashboard widgets, in the v2 look: the card, the empty and loading states, and the chart
 * colours. Chart colours are token names (var(--pine)), so light and dark both work. No hex colour in this folder.
 */

import React from 'react';
import { Card, EmptyState, Skeleton } from '../../ui-v2';

/** Series colours in the order a chart uses them: pine first, then the quiet tokens. */
export const CHART_COLORS = ['var(--pine)', 'var(--violet)', 'var(--gold)', 'var(--coral)', 'var(--mint)', 'var(--ink-3)'];

/** Props shared by the Recharts axes, grid and tooltip. */
export const AXIS_TICK = { fontSize: 12, fill: 'var(--ink-3)' };
export const AXIS_LINE = { stroke: 'var(--line)' };
export const GRID_STROKE = 'var(--line)';
export const TOOLTIP_STYLE: React.CSSProperties = {
  backgroundColor: 'var(--card)',
  border: '1px solid var(--line)',
  borderRadius: 'var(--r)',
  boxShadow: 'var(--shadow-menu)',
  color: 'var(--ink)',
  fontSize: 13,
};
export const LEGEND_STYLE: React.CSSProperties = { fontSize: 12, color: 'var(--ink-2)' };

/** A widget card with a title row. */
export const WidgetCard: React.FC<{
  title: React.ReactNode;
  aside?: React.ReactNode;
  className?: string;
  children: React.ReactNode;
}> = ({ title, aside, className, children }) => (
  <Card title={title} aside={aside} className={`aw ${className ?? ''}`.trim()}>
    <div className="awbody">{children}</div>
  </Card>
);

/** The "nothing to show" body: one icon and one line, as tall as the chart would have been. */
export const WidgetEmpty: React.FC<{
  title: string;
  icon: React.ReactNode;
  text?: string;
  height?: number;
}> = ({ title, icon, text, height }) => (
  <div className="awempty" style={height ? { minHeight: height } : undefined}>
    <EmptyState icon={icon} title={title} text={text} />
  </div>
);

/** A block as tall as the chart, while the data loads. */
export const WidgetLoading: React.FC<{ height?: number }> = ({ height = 200 }) => (
  <div aria-busy="true" aria-label="Loading">
    <Skeleton height={height} />
  </div>
);
