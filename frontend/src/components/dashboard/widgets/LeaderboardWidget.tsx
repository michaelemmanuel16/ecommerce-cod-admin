/**
 * Leaderboard Widget
 * Displays ranked list with horizontal bars
 */

import React, { useMemo } from 'react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  CartesianGrid,
  Tooltip,
  ResponsiveContainer,
} from 'recharts';
import { Trophy } from 'lucide-react';
import { LeaderboardConfig, WidgetProps } from '../../../config/types/dashboard';
import { formatValue } from '../../../utils/dashboard/formatters';
import { AXIS_LINE, AXIS_TICK, GRID_STROKE, TOOLTIP_STYLE, WidgetCard, WidgetEmpty, WidgetLoading } from './widgetKit';

interface LeaderboardWidgetProps extends WidgetProps {
  config: LeaderboardConfig;
}

export const LeaderboardWidget: React.FC<LeaderboardWidgetProps> = ({
  config,
  data,
  loading = false,
}) => {
  // Sort and limit data
  const leaderboardData = useMemo(() => {
    if (!Array.isArray(data)) return [];

    let sorted = [...data];

    // Sort by specified key
    sorted.sort((a, b) => {
      const aVal = a[config.config.sortBy] || 0;
      const bVal = b[config.config.sortBy] || 0;
      return config.config.sortOrder === 'asc' ? aVal - bVal : bVal - aVal;
    });

    // Limit to maxItems
    if (config.config.maxItems) {
      sorted = sorted.slice(0, config.config.maxItems);
    }

    return sorted;
  }, [data, config.config]);

  // Handle empty state
  if (!loading && leaderboardData.length === 0) {
    return (
      <WidgetCard title={config.title}>
        <WidgetEmpty icon={<Trophy />} title="No data available" height={config.height} />
      </WidgetCard>
    );
  }

  return (
    <WidgetCard title={config.title}>
      {loading ? (
        <WidgetLoading height={config.height} />
      ) : (
        <ResponsiveContainer width="100%" height={config.height}>
          <BarChart data={leaderboardData} layout="vertical">
            <CartesianGrid strokeDasharray="3 3" stroke={GRID_STROKE} horizontal={false} />
            <XAxis
              type="number"
              tick={AXIS_TICK}
              axisLine={AXIS_LINE}
              tickLine={AXIS_LINE}
              tickFormatter={(value) => {
                const formatted = formatValue(value, config.config.format);
                return formatted.formatted;
              }}
            />
            <YAxis
              type="category"
              dataKey={config.config.nameKey}
              tick={AXIS_TICK}
              axisLine={AXIS_LINE}
              tickLine={AXIS_LINE}
              width={150}
            />
            <Tooltip
              contentStyle={TOOLTIP_STYLE}
              cursor={{ fill: 'var(--hover)' }}
              formatter={(value: any) => {
                const formatted = formatValue(value, config.config.format);
                return formatted.formatted;
              }}
            />
            <Bar dataKey={config.config.valueKey} fill="var(--pine)" radius={[0, 6, 6, 0]} />
          </BarChart>
        </ResponsiveContainer>
      )}

      {/* Rank for the top 3 */}
      {config.config.showRank !== false && leaderboardData.length > 0 && (
        <ol className="awrank">
          {leaderboardData.slice(0, 3).map((item, index) => (
            <li key={index}>
              <span className="awrk num">{index + 1}</span>
              <span className="awrn">{item[config.config.nameKey]}</span>
              <b className="num">{formatValue(item[config.config.valueKey], config.config.format).formatted}</b>
            </li>
          ))}
        </ol>
      )}
    </WidgetCard>
  );
};
