/**
 * Donut Chart Widget
 * Displays proportional data in a donut/pie chart
 */

import React from 'react';
import { PieChart as PieChartIcon } from 'lucide-react';
import {
  PieChart,
  Pie,
  Cell,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import { DonutChartConfig, WidgetProps } from '../../../config/types/dashboard';
import { ORDER_STATUS_CONFIG } from '../../../utils/constants';
import { OrderStatus } from '../../../types';
import { STATUS_TONE } from '../../../pages/orders/model';
import type { TagTone } from '../../ui-v2';
import { CHART_COLORS, LEGEND_STYLE, TOOLTIP_STYLE, WidgetCard, WidgetEmpty, WidgetLoading } from './widgetKit';

interface DonutChartWidgetProps extends WidgetProps {
  config: DonutChartConfig;
}

// Status colour comes from the one tone map the Orders page uses (STATUS_TONE), mapped to tokens
const TONE_COLOR: Record<TagTone, string> = {
  ok: 'var(--mint)',
  bad: 'var(--coral)',
  warn: 'var(--gold)',
  v: 'var(--violet)',
  n: 'var(--ink-3)',
};

export const DonutChartWidget: React.FC<DonutChartWidgetProps> = ({
  config,
  data,
  loading = false,
}) => {
  // Prepare chart data with proper labels and colors
  let chartData = Array.isArray(data) ? data : [];

  // Transform status labels if data uses order statuses
  chartData = chartData.map((item: any) => {
    const statusKey = item[config.config.nameKey] as string;
    // Check if this is an order status
    if (statusKey && ORDER_STATUS_CONFIG[statusKey as OrderStatus]) {
      return {
        ...item,
        [config.config.nameKey]: ORDER_STATUS_CONFIG[statusKey as OrderStatus].label,
        _originalStatus: statusKey, // Keep original for color mapping
      };
    }
    return item;
  });

  // Generate colors based on status or use defaults
  const colors = chartData.map((item: any, index: number) => {
    if (item._originalStatus && STATUS_TONE[item._originalStatus as OrderStatus]) {
      return TONE_COLOR[STATUS_TONE[item._originalStatus as OrderStatus]];
    }
    return config.config.colors?.[index] || CHART_COLORS[index % CHART_COLORS.length];
  });

  // Handle empty state
  if (!loading && chartData.length === 0) {
    return (
      <WidgetCard title={config.title}>
        <WidgetEmpty icon={<PieChartIcon />} title="No data available" height={config.height} />
      </WidgetCard>
    );
  }

  return (
    <WidgetCard title={config.title}>
      {loading ? (
        <WidgetLoading height={config.height} />
      ) : (
        <ResponsiveContainer width="100%" height={config.height}>
          <PieChart>
            <Pie
              data={chartData}
              dataKey={config.config.valueKey}
              nameKey={config.config.nameKey}
              cx="50%"
              cy="50%"
              innerRadius={config.config.innerRadius || 0}
              outerRadius="80%"
              paddingAngle={2}
              stroke="var(--card)"
              label={config.config.showLabels !== false ? { fill: 'var(--ink-2)', fontSize: 12 } : false}
            >
              {chartData.map((entry, index) => (
                <Cell key={`cell-${index}`} fill={colors[index % colors.length]} />
              ))}
            </Pie>

            <Tooltip contentStyle={TOOLTIP_STYLE} />

            {config.config.showLegend !== false && (
              <Legend
                verticalAlign="bottom"
                height={36}
                wrapperStyle={LEGEND_STYLE}
                formatter={(value) => <span style={{ color: 'var(--ink-2)' }}>{value}</span>}
              />
            )}
          </PieChart>
        </ResponsiveContainer>
      )}
    </WidgetCard>
  );
};
