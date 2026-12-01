import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { format, startOfMonth } from 'date-fns';
import { Phone, MapPin, RefreshCw, Package, Search, X, ChevronDown } from 'lucide-react';
import clsx from 'clsx';
import { useAuthStore } from '../../stores/authStore';
import { deliveriesService, DeliveryListItem, DeliveryPagination, formatDeliveryAddress } from '../../services/deliveries.service';
import { EmptyState, Skeleton, Tag } from '../../components/ui-v2';
import { STATUS_TONE } from '../orders/model';
import { ORDER_STATUS_CONFIG } from '../../utils/constants';
import { ORDER_STATUS_LABELS } from '../../utils/orderStatus';
import { OrderStatus } from '../../types';
import { formatCurrency } from '../../utils/format';
import toast from 'react-hot-toast';

type Tab = 'all' | 'pending' | 'transit' | 'done';

const TAB_STATUS_MAP: Record<Tab, string | undefined> = {
  all: undefined,
  pending: 'ready_for_pickup',
  transit: 'out_for_delivery',
  // 'done' requires multiple statuses — handled separately
  done: undefined,
};

const DONE_STATUSES = ['delivered', 'failed_delivery'];
const PAGE_SIZE = 20;

export default function MobileDeliveries() {
  const navigate = useNavigate();
  const { user } = useAuthStore();
  const [deliveries, setDeliveries] = useState<DeliveryListItem[]>([]);
  const [pagination, setPagination] = useState<DeliveryPagination | null>(null);
  const [statusCounts, setStatusCounts] = useState<Record<string, number>>({});
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [activeTab, setActiveTab] = useState<Tab>('all');
  const [search, setSearch] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const searchTimeout = useRef<ReturnType<typeof setTimeout>>();

  // Pull-to-refresh state
  const scrollRef = useRef<HTMLDivElement>(null);
  const touchStartY = useRef(0);
  const [pullDistance, setPullDistance] = useState(0);

  const isAuthenticated = !!user;

  // MTD date range for filtering terminal statuses
  const mtdStartDate = useMemo(() => format(startOfMonth(new Date()), 'yyyy-MM-dd'), []);

  const fetchDeliveries = useCallback(async (opts: { page?: number; append?: boolean; refresh?: boolean } = {}) => {
    if (!isAuthenticated) return;
    const { page = 1, append = false, refresh = false } = opts;

    if (refresh) setRefreshing(true);
    else if (!append) setLoading(true);
    else setLoadingMore(true);

    try {
      // Build status filter based on active tab
      let status: string | undefined;
      if (activeTab === 'done') {
        status = DONE_STATUSES.join(',');
      } else {
        status = TAB_STATUS_MAP[activeTab];
      }

      const data = await deliveriesService.getAgentOrders({
        status,
        page,
        limit: PAGE_SIZE,
        search: search || undefined,
        startDate: mtdStartDate,
        endDate: new Date().toISOString(),
      });

      if (append) {
        setDeliveries(prev => [...prev, ...(data.deliveries || [])]);
      } else {
        setDeliveries(data.deliveries || []);
      }
      setPagination(data.pagination);
      if (data.statusCounts) setStatusCounts(data.statusCounts);
    } catch {
      toast.error('Failed to load deliveries');
    } finally {
      setLoading(false);
      setRefreshing(false);
      setLoadingMore(false);
    }
  }, [isAuthenticated, activeTab, search, mtdStartDate]);

  useEffect(() => {
    fetchDeliveries();
  }, [fetchDeliveries]);

  // Debounced search
  const handleSearchChange = (value: string) => {
    setSearchInput(value);
    if (searchTimeout.current) clearTimeout(searchTimeout.current);
    searchTimeout.current = setTimeout(() => {
      setSearch(value);
    }, 400);
  };

  const clearSearch = () => {
    setSearchInput('');
    setSearch('');
  };

  // Pull-to-refresh handlers
  const handleTouchStart = (e: React.TouchEvent) => {
    if (scrollRef.current && scrollRef.current.scrollTop === 0) {
      touchStartY.current = e.touches[0].clientY;
    }
  };

  const handleTouchMove = (e: React.TouchEvent) => {
    if (scrollRef.current && scrollRef.current.scrollTop === 0) {
      const diff = e.touches[0].clientY - touchStartY.current;
      if (diff > 0) {
        setPullDistance(Math.min(diff, 100));
      }
    }
  };

  const handleTouchEnd = () => {
    if (pullDistance > 60) {
      fetchDeliveries({ refresh: true });
    }
    setPullDistance(0);
  };

  const handleLoadMore = () => {
    if (pagination && pagination.page < pagination.pages) {
      fetchDeliveries({ page: pagination.page + 1, append: true });
    }
  };

  const hasMore = pagination ? pagination.page < pagination.pages : false;

  const formatTime = (dateStr: string | null) => {
    if (!dateStr) return '';
    return new Date(dateStr).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  };

  const tabCounts: Record<Tab, number | undefined> = {
    all: statusCounts.all,
    pending: statusCounts.ready_for_pickup,
    transit: statusCounts.out_for_delivery,
    done: (statusCounts.delivered || 0) + (statusCounts.failed_delivery || 0),
  };

  const tabs: { key: Tab; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'pending', label: ORDER_STATUS_LABELS.ready_for_pickup },
    { key: 'transit', label: ORDER_STATUS_LABELS.out_for_delivery },
    { key: 'done', label: 'Done' },
  ];

  return (
    <div className="m-page">
      {/* Header */}
      <div className="m-head">
        <div className="m-headrow">
          <h1>My deliveries</h1>
          <span className="m-date">
            {new Date().toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' })}
          </span>
        </div>

        {/* Search Bar */}
        <div className="m-search">
          <Search aria-hidden="true" />
          <input
            type="text"
            value={searchInput}
            onChange={e => handleSearchChange(e.target.value)}
            placeholder="Search name, phone, address, order #..."
            aria-label="Search deliveries"
          />
          {searchInput && (
            <button type="button" onClick={clearSearch} className="m-clear" aria-label="Clear search">
              <X aria-hidden="true" />
            </button>
          )}
        </div>

        {/* Filter Tabs */}
        <div className="m-chips" role="tablist" aria-label="Filter deliveries">
          {tabs.map(tab => (
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === tab.key}
              key={tab.key}
              onClick={() => setActiveTab(tab.key)}
              className={clsx('m-chip', activeTab === tab.key && 'on')}
            >
              {tab.label}
              {tabCounts[tab.key] != null ? ` (${tabCounts[tab.key]})` : ''}
            </button>
          ))}
        </div>
      </div>

      {/* Content */}
      <div
        ref={scrollRef}
        className="m-scroll"
        onTouchStart={handleTouchStart}
        onTouchMove={handleTouchMove}
        onTouchEnd={handleTouchEnd}
      >
        {/* Pull-to-refresh indicator */}
        {pullDistance > 0 && (
          <div className={clsx('m-pull', pullDistance > 60 && 'ready')} style={{ height: pullDistance }}>
            <RefreshCw aria-hidden="true" />
          </div>
        )}

        {/* Refreshing indicator */}
        {refreshing && (
          <div className="m-pull" style={{ height: 44 }} role="status">
            <RefreshCw className="m-spin" aria-hidden="true" />
            <span>Refreshing...</span>
          </div>
        )}

        <div className="m-list">
          {loading ? (
            <div aria-busy="true" aria-label="Loading" className="m-list" style={{ padding: 0 }}>
              {Array.from({ length: 4 }).map((_, i) => (
                <div key={i} className="card m-card">
                  <div className="m-row">
                    <Skeleton width={128} height={20} />
                    <Skeleton width={64} height={20} />
                  </div>
                  <Skeleton width={192} height={16} />
                  <div className="m-row">
                    <Skeleton width={112} height={20} />
                    <Skeleton width={48} height={16} />
                  </div>
                </div>
              ))}
            </div>
          ) : deliveries.length === 0 ? (
            <EmptyState
              icon={<Package />}
              title={search ? 'No deliveries match your search' :
                 activeTab === 'all' ? 'No deliveries assigned' :
                 activeTab === 'pending' ? 'No pending deliveries' :
                 activeTab === 'transit' ? 'No deliveries in transit' :
                 'No completed deliveries'}
              action={search ? <button type="button" onClick={clearSearch} className="btn">Clear search</button> : undefined}
            />
          ) : (
            <>
              {deliveries.map(delivery => {
                const customer = delivery.order?.customer;
                const customerName = customer ? `${customer.firstName} ${customer.lastName}` : 'Unknown';
                const address = formatDeliveryAddress(delivery.order);
                const status = (delivery.order?.status || '') as OrderStatus;
                const statusConfig = ORDER_STATUS_CONFIG[status];
                const open = () => navigate(delivery.id > 0 ? `/m/deliveries/${delivery.id}` : `/m/deliveries/order/${delivery.orderId}`);

                return (
                  <div
                    key={`${delivery.id}-${delivery.orderId}`}
                    role="link"
                    tabIndex={0}
                    onClick={open}
                    onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); open(); } }}
                    className="card m-card tap"
                  >
                    <div className="m-row">
                      <b>{customerName}</b>
                      <span className="m-amt num">
                        {formatCurrency(delivery.order?.totalAmount || 0)}
                      </span>
                    </div>

                    <p className="m-sub">{address}</p>

                    <div className="m-meta">
                      <Tag tone={STATUS_TONE[status] ?? 'n'} dot>
                        {statusConfig?.label || status}
                      </Tag>

                      <div className="m-actions">
                        {customer?.phoneNumber && (
                          <a
                            href={`tel:${customer.phoneNumber}`}
                            onClick={e => e.stopPropagation()}
                            className="m-iconlink"
                            aria-label={`Call ${customerName}`}
                          >
                            <Phone aria-hidden="true" />
                          </a>
                        )}
                        {delivery.order?.deliveryAddress && (
                          <a
                            href={`https://maps.google.com/?q=${encodeURIComponent(address)}`}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={e => e.stopPropagation()}
                            className="m-iconlink"
                            aria-label={`Open ${customerName}'s address in maps`}
                          >
                            <MapPin aria-hidden="true" />
                          </a>
                        )}
                        <span className="m-time">
                          {formatTime(delivery.scheduledTime || delivery.createdAt)}
                        </span>
                      </div>
                    </div>
                  </div>
                );
              })}

              {/* Load More */}
              {hasMore && (
                <button
                  type="button"
                  onClick={handleLoadMore}
                  disabled={loadingMore}
                  className="btn m-more"
                >
                  {loadingMore ? (
                    <>
                      <RefreshCw className="m-spin" aria-hidden="true" />
                      Loading...
                    </>
                  ) : (
                    <>
                      <ChevronDown aria-hidden="true" />
                      Load more ({pagination!.total - deliveries.length} remaining)
                    </>
                  )}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
}
