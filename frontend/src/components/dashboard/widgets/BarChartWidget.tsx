/**
 * Bar Chart Widget
 * Displays vertical or horizontal bar charts
 */

import React, { useMemo } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import { BarChartConfig, WidgetProps } from '../../../config/types/dashboard';
import { formatTooltipValue } from '../../../utils/dashboard/formatters';
import { BarChart3 } from 'lucide-react';
import { AXIS_LINE, AXIS_TICK, CHART_COLORS, GRID_STROKE, LEGEND_STYLE, TOOLTIP_STYLE, WidgetCard, WidgetEmpty, WidgetLoading } from './widgetKit';

interface BarChartWidgetProps extends WidgetProps {
  config: BarChartConfig;
}

export const BarChartWidget: React.FC<BarChartWidgetProps> = ({
  config,
  data,
  loading = false,
}) => {
  // Sort and limit data if maxBars is set
  const chartData = useMemo(() => {
    if (!Array.isArray(data)) return [];

    let processedData = [...data];

    // Limit to maxBars if specified
    if (config.config.maxBars) {
      processedData = processedData.slice(0, config.config.maxBars);
    }

    return processedData;
  }, [data, config.config.maxBars]);

  const colors = config.config.colors || CHART_COLORS;
  const yAxisKeys = Array.isArray(config.config.yAxis)
    ? config.config.yAxis
    : [config.config.yAxis];

  // Handle empty state
  if (!loading && chartData.length === 0) {
    return (
      <WidgetCard title={config.title}>
        <WidgetEmpty icon={<BarChart3 />} title="No data available" height={config.height} />
      </WidgetCard>
    );
  }

  const isHorizontal = config.config.orientation === 'horizontal';

  return (
    <WidgetCard title={config.title}>
      {loading ? (
        <WidgetLoading height={config.height} />
      ) : (
        <ResponsiveContainer width="100%" height={config.height}>
          <BarChart
            data={chartData}
            layout={isHorizontal ? 'vertical' : 'horizontal'}
          >
            <CartesianGrid strokeDasharray="3 3" stroke={GRID_STROKE} horizontal={!isHorizontal} />
            {isHorizontal ? (
              <>
                <XAxis
                  type="number"
                  tick={AXIS_TICK}
                  axisLine={AXIS_LINE}
                  tickLine={AXIS_LINE}
                  tickFormatter={(value) => formatTooltipValue(value, config.config.format)}
                />
                <YAxis
                  type="category"
                  dataKey={config.config.xAxis}
                  tick={AXIS_TICK}
                  axisLine={AXIS_LINE}
                  tickLine={AXIS_LINE}
                  width={120}
                />
              </>
            ) : (
              <>
                <XAxis dataKey={config.config.xAxis} tick={AXIS_TICK} axisLine={AXIS_LINE} tickLine={AXIS_LINE} />
                <YAxis
                  tick={AXIS_TICK}
                  axisLine={AXIS_LINE}
                  tickLine={AXIS_LINE}
                  tickFormatter={(value) => formatTooltipValue(value, config.config.format)}
                />
              </>
            )}
            <Tooltip
              contentStyle={TOOLTIP_STYLE}
              cursor={{ fill: 'var(--hover)' }}
              formatter={(value: any) => formatTooltipValue(value, config.config.format)}
            />
            {yAxisKeys.length > 1 && (
              <Legend wrapperStyle={{ ...LEGEND_STYLE, paddingTop: '20px' }} />
            )}

            {/* Render bars for each Y axis */}
            {yAxisKeys.map((yKey, index) => (
              <Bar
                key={yKey}
                dataKey={yKey}
                fill={colors[index % colors.length]}
                radius={isHorizontal ? [0, 6, 6, 0] : [6, 6, 0, 0]}
                stackId={config.config.stacked ? 'stack' : undefined}
              />
            ))}
          </BarChart>
        </ResponsiveContainer>
      )}
    </WidgetCard>
  );
};
