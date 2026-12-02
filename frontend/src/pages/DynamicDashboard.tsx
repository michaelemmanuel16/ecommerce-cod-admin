/**
 * Dynamic Dashboard Component
 * Main dashboard that loads configuration based on user role
 */

import React, { useState } from 'react';
import { format, startOfMonth } from 'date-fns';
import { useAuthStore } from '../stores/authStore';
import { dashboardConfigs } from '../config/dashboards';
import { DashboardLayout } from '../components/dashboard/DashboardLayout';
import { useDashboardData } from '../hooks/useDashboardData';
import type { DateRangePreset } from '../config/types/dashboard';
import { useV2Page } from '../components/shell/useV2Page';
import { EmptyState } from '../components/ui-v2';

export interface DateRangeFilter {
  preset?: DateRangePreset;
  startDate?: string;
  endDate?: string;
}

export const DynamicDashboard: React.FC = () => {
  const { user } = useAuthStore();
  useV2Page();

  // Get config based on user role
  const config = dashboardConfigs[user?.role || 'admin'];

  // Resolve preset to actual dates so fetchers receive startDate/endDate on initial load
  const [dateRange, setDateRange] = useState<DateRangeFilter>(() => {
    const now = new Date();
    return {
      preset: 'this_month',
      startDate: format(startOfMonth(now), 'yyyy-MM-dd'),
      endDate: format(now, 'yyyy-MM-dd'),
    };
  });

  // Fetch dashboard data
  const { data, loading, error, refetch } = useDashboardData(config, dateRange);

  // Handle no config found
  if (!config) {
    return (
      <div className="card">
        <EmptyState
          title="Dashboard not available"
          text={`No dashboard configuration found for role: ${user?.role || 'unknown'}`}
        />
      </div>
    );
  }

  return (
    <div>
      <DashboardLayout
        config={config}
        data={data}
        loading={loading}
        error={error}
        dateRange={dateRange}
        onDateRangeChange={setDateRange}
        onRefresh={refetch}
      />
    </div>
  );
};
