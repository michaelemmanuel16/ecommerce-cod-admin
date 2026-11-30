/**
 * Recent Activity Widget
 * Displays the 5-10 most recent notifications/activity feed
 */

import React from 'react';
import {
  Bell,
  Package,
  Truck,
  DollarSign,
  Users,
  CheckCircle,
  XCircle,
  AlertCircle,
  Info,
} from 'lucide-react';
import { WidgetProps, RecentActivityConfig } from '../../../config/types/dashboard';
import { formatDistanceToNow } from 'date-fns';
import { WidgetCard, WidgetEmpty } from './widgetKit';
import { Skeleton } from '../../ui-v2';

interface RecentActivityWidgetProps extends WidgetProps {
  config: RecentActivityConfig;
}

interface ActivityData {
  id: number;
  type: string;
  title: string;
  message: string;
  userName: string;
  userRole: string;
  isRead: boolean;
  createdAt: string;
  data?: any;
}

export const RecentActivityWidget: React.FC<RecentActivityWidgetProps> = ({
  config,
  data,
  loading = false,
}) => {
  const activities = Array.isArray(data) ? data : [];

  // Get icon based on activity type
  const getActivityIcon = (type: string) => {
    const iconMap: Record<string, React.ReactNode> = {
      order_created: <Package />,
      order_updated: <Package />,
      order_delivered: <CheckCircle />,
      order_cancelled: <XCircle />,
      payment_received: <DollarSign />,
      delivery_assigned: <Truck />,
      customer_added: <Users />,
      system_alert: <AlertCircle />,
      info: <Info />,
    };

    return iconMap[type] || <Bell />;
  };

  // Icon tone by activity type: one of the tag tones (ok, bad, warn, v, n)
  const getIconTone = (type: string) => {
    const toneMap: Record<string, string> = {
      order_created: 'n',
      order_updated: 'v',
      order_delivered: 'ok',
      order_cancelled: 'bad',
      payment_received: 'ok',
      delivery_assigned: 'warn',
      customer_added: 'n',
      system_alert: 'warn',
      info: 'n',
    };
    return toneMap[type] || 'n';
  };

  // Format time ago
  const getTimeAgo = (dateString: string) => {
    try {
      return formatDistanceToNow(new Date(dateString), { addSuffix: true });
    } catch {
      return 'Recently';
    }
  };

  // Format user role for display
  const formatRole = (role: string) => {
    return role
      .split('_')
      .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
      .join(' ');
  };

  // Handle empty state
  if (!loading && activities.length === 0) {
    return (
      <WidgetCard title={config.title}>
        <WidgetEmpty icon={<Bell />} title="No recent activity" text="Activity will appear here" height={config.height} />
      </WidgetCard>
    );
  }

  return (
    <WidgetCard
      title={config.title}
      aside={!loading && activities.length > 0 ? <Bell aria-hidden="true" /> : undefined}
    >
      {loading ? (
        <div className="awfeed" aria-busy="true" aria-label="Loading">
          {[...Array(5)].map((_, i) => (
            <div key={i} className="awact">
              <Skeleton width={36} height={36} />
              <div className="awact-main">
                <Skeleton width="75%" height={14} />
                <Skeleton width="50%" height={12} className="skelgap" />
              </div>
            </div>
          ))}
        </div>
      ) : (
        <ul className="awfeed" style={{ maxHeight: config.height }}>
          {activities.map((activity: ActivityData) => (
            <li key={activity.id} className="awact">
              {/* Activity Icon */}
              <span className={`awact-ic ${getIconTone(activity.type)}`} aria-hidden="true">
                {getActivityIcon(activity.type)}
              </span>

              {/* Activity Content */}
              <div className="awact-main">
                <p className="awact-title">{activity.title}</p>
                <p className="awact-msg">{activity.message}</p>
                <p className="awact-meta">
                  {activity.userName} · {formatRole(activity.userRole)} · {getTimeAgo(activity.createdAt)}
                </p>
              </div>

              {/* Unread Indicator */}
              {!activity.isRead && <span className="awunread" role="img" aria-label="Unread" />}
            </li>
          ))}
        </ul>
      )}

      {!loading && activities.length > 0 && (
        <div className="awfoot">
          <button
            type="button"
            className="btn"
            onClick={() => {
              window.location.href = '/notifications';
            }}
          >
            View all activity
          </button>
        </div>
      )}
    </WidgetCard>
  );
};
