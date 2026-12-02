/**
 * Orders Awaiting Action Widget
 * Displays the 5 most recent orders with status pending_confirmation
 */

import React from 'react';
import { CheckCircle2, ChevronRight, Clock, MapPin, Phone } from 'lucide-react';
import { formatCurrency } from '../../../utils/format';
import { WidgetProps, OrdersAwaitingConfig } from '../../../config/types/dashboard';
import { formatDistanceToNow } from 'date-fns';
import { Skeleton, Tag } from '../../ui-v2';
import { WidgetCard, WidgetEmpty } from './widgetKit';

interface OrdersAwaitingWidgetProps extends WidgetProps {
  config: OrdersAwaitingConfig;
}

interface OrderData {
  id: number;
  orderNumber: string;
  customerName: string;
  customerPhone: string;
  customerArea: string;
  totalAmount: number;
  createdAt: string;
  repName: string;
}

export const OrdersAwaitingWidget: React.FC<OrdersAwaitingWidgetProps> = ({
  config,
  data,
  loading = false,
}) => {
  const orders = Array.isArray(data) ? data : [];

  // Format time ago
  const getTimeAgo = (dateString: string) => {
    try {
      return formatDistanceToNow(new Date(dateString), { addSuffix: true });
    } catch {
      return 'Recently';
    }
  };

  const isPickup = config.dataSource === 'readyForPickup';

  // Handle empty state
  if (!loading && orders.length === 0) {
    return (
      <WidgetCard title={config.title}>
        <WidgetEmpty
          icon={<CheckCircle2 />}
          title={isPickup ? 'No orders to pick up' : 'No orders awaiting confirmation'}
          text="All caught up"
          height={config.height}
        />
      </WidgetCard>
    );
  }

  return (
    <WidgetCard
      title={config.title}
      aside={!loading && orders.length > 0 ? <Tag tone="warn">{orders.length} {isPickup ? 'ready' : 'pending'}</Tag> : undefined}
    >
      {loading ? (
        <div className="awlist" aria-busy="true" aria-label="Loading">
          {[...Array(3)].map((_, i) => (
            <Skeleton key={i} height={96} />
          ))}
        </div>
      ) : (
        <div className="awlist" style={{ maxHeight: config.height }}>
          {orders.map((order: OrderData) => (
            <button
              type="button"
              key={order.id}
              className="aworder"
              onClick={() => {
                // Navigate to order detail page
                window.location.href = `/orders/${order.id}`;
              }}
            >
              <span className="awo-top">
                <span className="awo-id">
                  <b>{order.orderNumber}</b>
                  <span className="awo-name">{order.customerName}</span>
                </span>
                <ChevronRight />
              </span>
              <span className="awo-meta">
                <span><Phone />{order.customerPhone}</span>
                <span><MapPin />{order.customerArea}</span>
              </span>
              <span className="awo-foot">
                <span className="awo-amt num">{formatCurrency(order.totalAmount)}</span>
                <span className="awo-time"><Clock />{getTimeAgo(order.createdAt)}</span>
                {order.repName && <span className="awo-rep">Rep: {order.repName}</span>}
              </span>
            </button>
          ))}
        </div>
      )}

      {!loading && orders.length > 0 && (
        <div className="awfoot">
          <button
            type="button"
            className="btn"
            onClick={() => {
              window.location.href = config.dataSource === 'readyForPickup'
                ? '/m/deliveries'
                : '/orders?status=pending_confirmation';
            }}
          >
            {config.dataSource === 'readyForPickup' ? 'View all deliveries' : 'View all pending orders'}
            <ChevronRight />
          </button>
        </div>
      )}
    </WidgetCard>
  );
};
