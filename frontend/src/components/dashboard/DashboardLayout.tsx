/**
 * Dashboard Layout Component
 * Renders dashboard from configuration
 */

import React, { useState } from 'react';
import { RefreshCw } from 'lucide-react';
import { DashboardConfig, DashboardData } from '../../config/types/dashboard';
import { WidgetRenderer } from './WidgetRenderer';
import { DateRangePicker } from '../ui/DateRangePicker';
import { Button, Tag } from '../ui-v2';
import { DateRangeFilter } from '../../pages/DynamicDashboard';

interface DashboardLayoutProps {
  config: DashboardConfig;
  data: DashboardData;
  loading?: boolean;
  error?: Error | null;
  dateRange?: DateRangeFilter;
  onDateRangeChange?: (range: DateRangeFilter) => void;
  onRefresh?: () => void;
}

export const DashboardLayout: React.FC<DashboardLayoutProps> = ({
  config,
  data,
  loading = false,
  error = null,
  dateRange,
  onDateRangeChange,
  onRefresh,
}) => {
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = async () => {
    if (onRefresh) {
      setRefreshing(true);
      try {
        await onRefresh();
      } finally {
        setRefreshing(false);
      }
    }
  };

  return (
    <section className="agenthome" aria-busy={loading}>
      {/* Header */}
      <div className="head">
        <div>
          <h1>{config.title}</h1>
          {config.description && <p>{config.description}</p>}
        </div>

        <div className="hd-actions">
          {/* Live Indicator (when real-time is enabled) */}
          {config.realtimeEvents && config.realtimeEvents.length > 0 && (
            <Tag tone="ok" dot>Live</Tag>
          )}

          {/* Date Range Picker */}
          {onDateRangeChange && (
            <div className="awdate dashboard-date-picker">
              <DateRangePicker
                startDate={dateRange?.startDate}
                endDate={dateRange?.endDate}
                onChange={(start, end) => {
                  if (start && end) {
                    onDateRangeChange({
                      startDate: start,
                      endDate: end,
                    });
                  } else {
                    onDateRangeChange({
                      preset: config.defaultDateRange || 'last-30-days',
                    });
                  }
                }}
                placeholder="Filter by date range"
              />
            </div>
          )}

          {/* Refresh Button */}
          {onRefresh && (
            <Button
              size="icon"
              onClick={handleRefresh}
              disabled={refreshing || loading}
              title="Refresh dashboard"
              aria-label="Refresh dashboard"
            >
              <RefreshCw className={refreshing ? 'spin' : undefined} />
            </Button>
          )}
        </div>
      </div>

      {/* Global Error */}
      {error && (
        <p className="awerror" role="alert">
          <b>Error loading dashboard:</b> {error.message}
        </p>
      )}

      {/* Stat Cards Grid */}
      <div className="grid kpis awkpis">
        {config.statCards.map((cardConfig) => (
          <WidgetRenderer
            key={cardConfig.id}
            config={cardConfig}
            data={data}
            loading={loading}
            error={error}
            dataFilters={config.dataFilters}
          />
        ))}
      </div>

      {/* Charts Grid - Grouped by Row */}
      {renderChartsByRow(config.charts, data, loading, error, config.dataFilters)}
    </section>
  );
};

/**
 * Column span of a chart inside its row (1 to 3)
 */
function getColSpan(position: any): number {
  // Handle undefined/null position with default values
  const { colSpan = 1 } = position || {};
  return Math.min(Math.max(colSpan, 1), 3);
}

/**
 * Render charts grouped by row
 */
function renderChartsByRow(
  charts: any[],
  data: DashboardData,
  loading: boolean,
  error: Error | null,
  dataFilters?: any
) {
  // Group charts by row
  const chartsByRow: Record<number, any[]> = {};

  charts.forEach((chart) => {
    const row = chart.gridPosition?.row || 1;
    if (!chartsByRow[row]) {
      chartsByRow[row] = [];
    }
    chartsByRow[row].push(chart);
  });

  // Sort rows
  const sortedRows = Object.keys(chartsByRow)
    .map(Number)
    .sort((a, b) => a - b);

  return (
    <>
      {sortedRows.map((rowNum) => {
        const rowCharts = chartsByRow[rowNum];

        // Calculate total colSpan for this row
        const totalColSpan = rowCharts.reduce<number>(
          (sum: number, chart) => sum + (chart.gridPosition?.colSpan || 1),
          0
        );

        return (
          <div
            key={`row-${rowNum}`}
            className="grid awrow"
            style={{ '--cols': Math.min(totalColSpan, 4) } as React.CSSProperties}
          >
            {rowCharts.map((chartConfig) => {
              return (
                <div key={chartConfig.id} className="awcell" style={{ '--span': getColSpan(chartConfig.gridPosition) } as React.CSSProperties}>
                  <WidgetRenderer
                    config={chartConfig}
                    data={data}
                    loading={loading}
                    error={error}
                    dataFilters={dataFilters}
                  />
                </div>
              );
            })}
          </div>
        );
      })}
    </>
  );
}
