/**
 * Stat Card Widget
 * Displays a single metric with a value, trend, and subtitle (v2 Tile)
 */

import React from 'react';
import { ChevronRight, Info } from 'lucide-react';
import { StatCardConfig, WidgetProps, DashboardData } from '../../../config/types/dashboard';
import { formatValue } from '../../../utils/dashboard/formatters';
import { calculateTrend } from '../../../utils/dashboard/trendCalculator';
import { resolveTemplate, resolveDataSource } from '../../../utils/dashboard/dataResolver';
import { Skeleton, Tag, Tile, Tooltip } from '../../ui-v2';

interface StatCardWidgetProps extends WidgetProps {
  config: StatCardConfig;
  fullDashboardData?: DashboardData;
}

export const StatCardWidget: React.FC<StatCardWidgetProps> = ({
  config,
  data,
  loading = false,
  fullDashboardData,
}) => {
  // Format the main value
  const formattedValue = formatValue(data, config.format);

  // Calculate trend if enabled
  let trendData = null;
  if (config.trend?.enabled && fullDashboardData) {
    const currentValue = typeof data === 'number' ? data : parseFloat(String(data));

    // Determine the previous value (comparison value)
    let previousValue = undefined;
    const comparisonPath = config.trend.comparisonSource || config.trend.dataSource;

    if (comparisonPath) {
      previousValue = resolveDataSource(fullDashboardData, comparisonPath);
    }

    if (!isNaN(currentValue) && previousValue !== undefined && !isNaN(previousValue)) {
      trendData = calculateTrend(currentValue, previousValue, config.trend.inverted);
    }
  }

  // Resolve subtitle template. An empty value shows no sub-line, so it never names a source for a dash.
  let subtitleText = '';
  const hasValue = data !== undefined && data !== null && data !== '';
  if (config.subtitle && fullDashboardData && hasValue) {
    subtitleText = resolveTemplate(
      config.subtitle.template,
      fullDashboardData,
      config.subtitle.dataSources
    );
  }

  // Determine onboarding CSS classes based on config.id (for sales rep tour)
  const getOnboardingClasses = () => {
    if (config.id === 'my-commission') return 'onboarding-earnings-card';
    if (config.id === 'my-pending-orders') return 'onboarding-pending-orders';
    if (config.id === 'my-total-orders' || config.id === 'my-conversion-rate') {
      return 'onboarding-stats-cards';
    }
    return '';
  };

  const label = (
    <span className="awlabel">
      {config.title}
      {/* Info tooltip (if provided) */}
      {config.info && (
        <Tooltip label={config.info}>
          <button type="button" className="awinfo" aria-label={`About ${config.title}`}>{/* check-static:allow tooltip trigger, it has no action */}
            <Info />
          </button>
        </Tooltip>
      )}
    </span>
  );

  const trend = trendData && !loading && (
    <Tag tone={trendData.direction === 'neutral' ? 'n' : trendData.isPositive ? 'ok' : 'bad'}>
      {trendData.direction === 'up' ? '+' : trendData.direction === 'down' ? '-' : ''}
      {trendData.percentage}%
    </Tag>
  );

  if (loading) {
    return (
      <div className={`card kpi ${getOnboardingClasses()}`.trim()} aria-busy="true" aria-label="Loading">
        <div className="l">{label}</div>
        <Skeleton width={128} height={32} className="skelgap" />
        <Skeleton width="60%" height={14} className="skelgap" />
      </div>
    );
  }

  return (
    <div className={`awstat ${getOnboardingClasses()}`.trim()}>
      <Tile
        label={label}
        value={formattedValue.formatted}
        footer={
          (subtitleText || trend) ? (
            <>
              <span>{subtitleText}</span>
              {trend}
            </>
          ) : undefined
        }
      />
      {/* Optional click handler indicator */}
      {config.onClick && (
        <button type="button" className="awmore">{/* check-static:allow config.onClick is a name with no handler wired (as before) */}
          View details
          <ChevronRight />
        </button>
      )}
    </div>
  );
};
