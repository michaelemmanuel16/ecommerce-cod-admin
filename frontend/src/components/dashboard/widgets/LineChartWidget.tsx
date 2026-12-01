/**
 * Line Chart Widget
 * Displays time series data with optional moving average
 */

import React, { useMemo } from 'react';
import {
  LineChart,
  Line,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  Legend,
  ResponsiveContainer,
} from 'recharts';
import { LineChartConfig, WidgetProps } from '../../../config/types/dashboard';
import { formatTooltipValue } from '../../../utils/dashboard/formatters';
import { calculateMovingAverage } from '../../../utils/dashboard/trendCalculator';
import { LineChart as LineChartIcon } from 'lucide-react';
import { AXIS_LINE, AXIS_TICK, CHART_COLORS, GRID_STROKE, LEGEND_STYLE, TOOLTIP_STYLE, WidgetCard, WidgetEmpty, WidgetLoading } from './widgetKit';

interface LineChartWidgetProps extends WidgetProps {
  config: LineChartConfig;
}

export const LineChartWidget: React.FC<LineChartWidgetProps> = ({
  config,
  data,
  loading = false,
}) => {
  // Prepare chart data with moving average if enabled
  const chartData = useMemo(() => {
    if (!Array.isArray(data) || data.length === 0) return [];

    let processedData = [...data];

    // Add moving average if enabled
    if (config.config.showMovingAverage && config.config.yAxis.length > 0) {
      const primaryYAxis = config.config.yAxis[0];
      const values = data.map((item) => item[primaryYAxis] || 0);
      const maValues = calculateMovingAverage(
        values,
        config.config.movingAverageWindow || 7
      );

      processedData = data.map((item, index) => ({
        ...item,
        [`${primaryYAxis}_ma`]: maValues[index],
      }));
    }

    return processedData;
  }, [data, config.config]);

  // Get colors with defaults
  const colors = config.config.colors || CHART_COLORS;

  // Handle empty state
  if (!loading && (!data || (Array.isArray(data) && data.length === 0))) {
    return (
      <WidgetCard title={config.title}>
        <WidgetEmpty icon={<LineChartIcon />} title="No data available" height={config.height} />
      </WidgetCard>
    );
  }

  return (
    <WidgetCard title={config.title}>
      {loading ? (
        <WidgetLoading height={config.height} />
      ) : (
        <ResponsiveContainer width="100%" height={config.height}>
          <LineChart data={chartData}>
            <CartesianGrid strokeDasharray="3 3" stroke={GRID_STROKE} />
            <XAxis dataKey={config.config.xAxis} tick={AXIS_TICK} tickLine={AXIS_LINE} />
            <YAxis tick={AXIS_TICK} tickLine={AXIS_LINE} axisLine={AXIS_LINE} />
            <Tooltip
              contentStyle={TOOLTIP_STYLE}
              formatter={(value: any, name: string) => {
                // Format tooltip value based on data type from config
                const formattedValue = typeof value === 'number'
                  ? formatTooltipValue(value, config.config.format || 'number')
                  : value;
                return [formattedValue, formatLegendName(name)];
              }}
            />
            <Legend
              wrapperStyle={{ ...LEGEND_STYLE, paddingTop: '20px' }}
              formatter={(value) => formatLegendName(value)}
            />

            {/* Render lines for each Y axis */}
            {config.config.yAxis.map((yKey, index) => (
              <Line
                key={yKey}
                type="monotone"
                dataKey={yKey}
                stroke={colors[index % colors.length]}
                strokeWidth={config.config.strokeWidth || 2}
                dot={config.config.showDots !== false ? { r: 4 } : false}
                activeDot={{ r: 6 }}
                fill={config.config.fill ? colors[index % colors.length] : undefined}
                fillOpacity={config.config.fill ? 0.1 : undefined}
              />
            ))}

            {/* Render moving average line if enabled */}
            {config.config.showMovingAverage && config.config.yAxis.length > 0 && (
              <Line
                type="monotone"
                dataKey={`${config.config.yAxis[0]}_ma`}
                stroke={colors[0]}
                strokeWidth={1.5}
                strokeDasharray="5 5"
                dot={false}
                name={`${config.config.yAxis[0]} (${config.config.movingAverageWindow || 7}d MA)`}
              />
            )}
          </LineChart>
        </ResponsiveContainer>
      )}
    </WidgetCard>
  );
};

/**
 * Helper to format legend names (remove underscores, capitalize)
 */
function formatLegendName(name: string): string {
  return name
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (char) => char.toUpperCase())
    .replace(' Ma', ' MA'); // Fix moving average label
}
