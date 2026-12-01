import { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import { Wallet, RefreshCw, Send, CheckCircle, XCircle, Camera, AlertTriangle, FileText } from 'lucide-react';
import { useAuthStore } from '../../stores/authStore';
import { financialService, CollectionRecord } from '../../services/financial.service';
import { deliveriesService } from '../../services/deliveries.service';
import { resizeImage } from '../../utils/imageResize';
import { currencySymbol, formatCurrency } from '../../utils/format';
import { EmptyState, Select, Skeleton, Tag, type TagTone } from '../../components/ui-v2';
import clsx from 'clsx';
import toast from 'react-hot-toast';

type Tab = 'collections' | 'deposits' | 'new';

const DEPOSIT_METHODS = [
  { value: 'mobile_money', label: 'Mobile money' },
  { value: 'bank_transfer', label: 'Bank transfer' },
  { value: 'cash', label: 'Cash' },
  { value: 'check', label: 'Cheque' },
] as const;

const DEPOSIT_METHOD_LABELS: Record<string, string> = Object.fromEntries(
  DEPOSIT_METHODS.map(m => [m.value, m.label])
);

// Collection and deposit statuses (not order statuses): a Tag tone and a label each
const COLLECTION_STATUS_CONFIG: Record<string, { tone: TagTone; label: string }> = {
  draft: { tone: 'n', label: 'Draft' },
  verified: { tone: 'v', label: 'Verified' },
  approved: { tone: 'ok', label: 'Approved' },
  deposited: { tone: 'ok', label: 'Deposited' },
  reconciled: { tone: 'ok', label: 'Reconciled' },
};

const DEPOSIT_STATUS_CONFIG: Record<string, { tone: TagTone; label: string }> = {
  pending: { tone: 'warn', label: 'Pending' },
  verified: { tone: 'ok', label: 'Verified' },
  rejected: { tone: 'bad', label: 'Rejected' },
};

interface AgentBalance {
  id: number;
  agentId: number;
  totalCollected: number;
  totalDeposited: number;
  currentBalance: number;
  lastSettlementDate?: string;
  isBlocked: boolean;
}

interface DepositRecord {
  id: number;
  agentId: number;
  amount: number;
  status: 'pending' | 'verified' | 'rejected';
  depositDate: string;
  depositMethod: string;
  referenceNumber: string;
  notes?: string;
  receiptUrl?: string;
}

export default function MobileCollections() {
  const { user } = useAuthStore();
  const [activeTab, setActiveTab] = useState<Tab>('collections');

  // Balance state
  const [balance, setBalance] = useState<AgentBalance | null>(null);
  const [balanceLoading, setBalanceLoading] = useState(true);

  // Collections state
  const [collections, setCollections] = useState<CollectionRecord[]>([]);
  const [collectionsLoading, setCollectionsLoading] = useState(true);

  // Deposits state — lazy-loaded on first tab visit
  const [deposits, setDeposits] = useState<DepositRecord[]>([]);
  const [depositsLoading, setDepositsLoading] = useState(false);
  const depositsLoaded = useRef(false);

  // Pull-to-refresh — use ref to avoid per-frame re-renders
  const scrollRef = useRef<HTMLDivElement>(null);
  const touchStartY = useRef(0);
  const pullDistanceRef = useRef(0);
  const [pullVisible, setPullVisible] = useState(false);
  const [pullReady, setPullReady] = useState(false);
  const pullIndicatorRef = useRef<HTMLDivElement>(null);
  const [refreshing, setRefreshing] = useState(false);

  // New deposit form state
  const [amount, setAmount] = useState('');
  const [depositMethod, setDepositMethod] = useState('');
  const [notes, setNotes] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  const photoPreview = useMemo(() => (photo ? URL.createObjectURL(photo) : null), [photo]);
  useEffect(() => {
    return () => {
      if (photoPreview) URL.revokeObjectURL(photoPreview);
    };
  }, [photoPreview]);

  // Derive balance from actual collections (source of truth), not the AgentBalance table
  // which can drift out of sync. This matches what the admin aging report shows.
  const collectionsSummary = useMemo(() => {
    let totalCollected = 0;
    let outstanding = 0;
    for (const c of collections) {
      const amt = Number(c.amount);
      totalCollected += amt;
      // Outstanding = not yet reconciled (draft, verified, approved are still owed)
      if (c.status !== 'deposited' && c.status !== 'reconciled') {
        outstanding += amt;
      }
    }
    const deposited = totalCollected - outstanding;
    return { totalCollected, deposited, outstanding };
  }, [collections]);

  const outstandingBalance = collectionsSummary.outstanding;

  // Only show non-reconciled collections — agents don't need to see settled items
  const pendingCollections = useMemo(
    () => collections.filter(c => c.status !== 'reconciled'),
    [collections]
  );

  const todayStr = useMemo(
    () => new Date().toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }),
    []
  );

  const fetchBalance = useCallback(async () => {
    if (!user) return;
    try {
      const data = await financialService.getAgentBalance(user.id);
      setBalance(data);
    } catch {
      setBalance(null);
    } finally {
      setBalanceLoading(false);
    }
  }, [user]);

  const fetchCollections = useCallback(async () => {
    if (!user) return;
    setCollectionsLoading(true);
    try {
      const data = await financialService.getAgentCollections(user.id);
      setCollections(data);
    } catch {
      toast.error('Failed to load collections');
    } finally {
      setCollectionsLoading(false);
    }
  }, [user]);

  const fetchDeposits = useCallback(async () => {
    if (!user) return;
    setDepositsLoading(true);
    try {
      const data = await financialService.getAgentDeposits({ agentId: user.id });
      setDeposits(data);
      depositsLoaded.current = true;
    } catch {
      toast.error('Failed to load deposits');
    } finally {
      setDepositsLoading(false);
    }
  }, [user]);

  // Load balance + collections on mount, deposits lazily
  useEffect(() => {
    fetchBalance();
    fetchCollections();
  }, [fetchBalance, fetchCollections]);

  // Lazy-load deposits when tab is first activated
  useEffect(() => {
    if ((activeTab === 'deposits' || activeTab === 'new') && !depositsLoaded.current) {
      fetchDeposits();
    }
  }, [activeTab, fetchDeposits]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    const fetches = [fetchBalance(), fetchCollections()];
    if (depositsLoaded.current) fetches.push(fetchDeposits());
    await Promise.all(fetches);
    setRefreshing(false);
  }, [fetchBalance, fetchCollections, fetchDeposits]);

  // Pull-to-refresh handlers — use refs to avoid per-frame state updates
  const handleTouchStart = useCallback((e: React.TouchEvent) => {
    if (scrollRef.current && scrollRef.current.scrollTop === 0) {
      touchStartY.current = e.touches[0].clientY;
    }
  }, []);

  const handleTouchMove = useCallback((e: React.TouchEvent) => {
    if (scrollRef.current && scrollRef.current.scrollTop === 0) {
      const diff = e.touches[0].clientY - touchStartY.current;
      if (diff > 0) {
        pullDistanceRef.current = Math.min(diff, 100);
        // Update DOM directly to avoid React re-renders
        if (pullIndicatorRef.current) {
          pullIndicatorRef.current.style.height = `${pullDistanceRef.current}px`;
          pullIndicatorRef.current.style.display = pullDistanceRef.current > 0 ? 'flex' : 'none';
        }
        const ready = pullDistanceRef.current > 60;
        if (ready !== pullReady) setPullReady(ready);
        if (!pullVisible) setPullVisible(true);
      }
    }
  }, [pullReady, pullVisible]);

  const handleTouchEnd = useCallback(() => {
    if (pullDistanceRef.current > 60) handleRefresh();
    pullDistanceRef.current = 0;
    if (pullIndicatorRef.current) {
      pullIndicatorRef.current.style.height = '0px';
      pullIndicatorRef.current.style.display = 'none';
    }
    setPullVisible(false);
    setPullReady(false);
  }, [handleRefresh]);

  const handlePhotoCapture = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const resized = await resizeImage(file);
      setPhoto(resized);
    } catch {
      toast.error('Failed to process photo');
    }
  };

  const handleSubmitDeposit = async () => {
    if (!amount || parseFloat(amount) <= 0) {
      toast.error('Enter a valid amount');
      return;
    }
    if (!depositMethod) {
      toast.error('Select a deposit method');
      return;
    }
    if (parseFloat(amount) > outstandingBalance) {
      toast.error('Amount exceeds your outstanding balance');
      return;
    }

    setSubmitting(true);
    try {
      let receiptUrl: string | undefined;
      if (photo) {
        const uploadResult = await deliveriesService.uploadImage(photo);
        receiptUrl = uploadResult.imageUrl;
      }

      // Auto-generate reference number (backend requires unique value)
      const now = new Date();
      const date = `${now.getFullYear()}${String(now.getMonth() + 1).padStart(2, '0')}${String(now.getDate()).padStart(2, '0')}`;
      const rand = Math.random().toString(36).slice(2, 6).toUpperCase();
      const ref = `DEP-${date}-${rand}`;

      await financialService.createDeposit({
        amount: parseFloat(amount),
        depositMethod,
        referenceNumber: ref,
        notes: notes.trim() || undefined,
        receiptUrl,
      });

      toast.success('Deposit submitted successfully');
      // Reset form
      setAmount('');
      setDepositMethod('');
      setNotes('');
      setPhoto(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
      // Refresh data
      setActiveTab('deposits');
      await Promise.all([fetchBalance(), fetchDeposits()]);
    } catch (error: any) {
      toast.error(error?.response?.data?.message || 'Failed to submit deposit');
    } finally {
      setSubmitting(false);
    }
  };

  const tabs = useMemo<{ key: Tab; label: string; count?: number }[]>(() => [
    { key: 'collections', label: 'Collections', count: pendingCollections.length },
    { key: 'deposits', label: 'Deposits', count: depositsLoaded.current ? deposits.length : undefined },
    { key: 'new', label: 'New deposit' },
  ], [pendingCollections.length, deposits.length]);

  const skeletonCard = (i: number) => (
    <div key={i} className="card m-card">
      <div className="m-row"><Skeleton width={96} height={16} /><Skeleton width={64} height={16} /></div>
      <Skeleton width={160} height={16} />
      <div className="m-row"><Skeleton width={80} height={20} /><Skeleton width={48} height={16} /></div>
    </div>
  );

  return (
    <div className="m-page">
      {/* Header */}
      <div className="m-head">
        <div className="m-headrow">
          <h1>Collections</h1>
          <span className="m-date">{todayStr}</span>
        </div>

        {/* Outstanding Balance */}
        {collectionsLoading ? (
          <Skeleton height={56} className="skelgap" />
        ) : (
          <div className={clsx('m-owe', outstandingBalance > 0 ? 'due' : 'clear')}>
            <span>{outstandingBalance > 0 ? 'You owe' : 'All settled'}</span>
            <b className="num">{formatCurrency(outstandingBalance)}</b>
          </div>
        )}

        {/* Tab Bar */}
        <div className="m-chips" role="tablist" aria-label="Collections">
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
              {tab.count != null ? ` (${tab.count})` : ''}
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
        {/* Pull-to-refresh indicator, DOM-driven to avoid per-frame re-renders */}
        <div
          ref={pullIndicatorRef}
          className={clsx('m-pull', pullReady && 'ready')}
          style={{ height: 0, display: 'none' }}
        >
          <RefreshCw aria-hidden="true" />
        </div>
        {refreshing && (
          <div className="m-pull" style={{ height: 44 }} role="status">
            <RefreshCw className="m-spin" aria-hidden="true" />
            <span>Refreshing...</span>
          </div>
        )}

        <div className="m-list">
          {/* Collections Tab */}
          {activeTab === 'collections' && (
            collectionsLoading ? (
              <div aria-busy="true" aria-label="Loading" className="m-list" style={{ padding: 0 }}>
                {Array.from({ length: 3 }).map((_, i) => skeletonCard(i))}
              </div>
            ) : pendingCollections.length === 0 ? (
              <EmptyState icon={<Wallet />} title="No collections yet" text="Collections appear when you deliver orders" />
            ) : (
              pendingCollections.map((c) => {
                const statusConfig = COLLECTION_STATUS_CONFIG[c.status] || { tone: 'n' as TagTone, label: c.status };
                return (
                  <div key={c.id} className="card m-card">
                    <div className="m-row">
                      <b>Order #{c.order?.id || c.orderId}</b>
                      <span className="m-amt num">{formatCurrency(Number(c.amount))}</span>
                    </div>
                    {c.order?.customer && (
                      <p className="m-sub">
                        {c.order.customer.firstName} {c.order.customer.lastName}
                      </p>
                    )}
                    <div className="m-row">
                      <Tag tone={statusConfig.tone} dot>{statusConfig.label}</Tag>
                      <span className="m-time">{new Date(c.collectionDate).toLocaleDateString()}</span>
                    </div>
                  </div>
                );
              })
            )
          )}

          {/* Deposits Tab */}
          {activeTab === 'deposits' && (
            depositsLoading ? (
              <div aria-busy="true" aria-label="Loading" className="m-list" style={{ padding: 0 }}>
                {Array.from({ length: 3 }).map((_, i) => skeletonCard(i))}
              </div>
            ) : deposits.length === 0 ? (
              <EmptyState icon={<Send />} title="No deposits yet" text="Submit a deposit to track your payments" />
            ) : (
              deposits.map((d) => {
                const statusConfig = DEPOSIT_STATUS_CONFIG[d.status] || { tone: 'n' as TagTone, label: d.status };
                return (
                  <div key={d.id} className="card m-card">
                    <div className="m-row">
                      <b>Ref: {d.referenceNumber}</b>
                      <span className="m-amt num">{formatCurrency(Number(d.amount))}</span>
                    </div>
                    <p className="m-sub">
                      {DEPOSIT_METHOD_LABELS[d.depositMethod] || d.depositMethod}
                    </p>
                    <div className="m-row">
                      <Tag tone={statusConfig.tone} dot>{statusConfig.label}</Tag>
                      <div className="m-actions">
                        {d.receiptUrl && (
                          <a href={d.receiptUrl} target="_blank" rel="noopener noreferrer" className="m-receipt" aria-label="Open receipt">
                            <FileText aria-hidden="true" />
                          </a>
                        )}
                        <span className="m-time">{new Date(d.depositDate).toLocaleDateString()}</span>
                      </div>
                    </div>
                  </div>
                );
              })
            )
          )}

          {/* New Deposit Tab */}
          {activeTab === 'new' && (
            <div className="m-form">
              {outstandingBalance <= 0 && (
                <div className="m-note ok">
                  <CheckCircle aria-hidden="true" />
                  <p>No outstanding balance. You're all settled.</p>
                </div>
              )}

              {outstandingBalance > 0 && (
                <div className="m-note warn">
                  <AlertTriangle aria-hidden="true" />
                  <div>
                    <b>Outstanding: {formatCurrency(outstandingBalance)}</b>
                    <small>Submit a deposit to clear your balance</small>
                  </div>
                </div>
              )}

              {/* Amount */}
              <div className="fl">
                <label htmlFor="m-dep-amount">Amount</label>
                <div className="m-money">
                  <span aria-hidden="true">{currencySymbol()}</span>
                  <input
                    id="m-dep-amount"
                    type="number"
                    step="0.01"
                    min="0.1"
                    max={outstandingBalance || undefined}
                    value={amount}
                    onChange={e => setAmount(e.target.value)}
                    placeholder="0.00"
                    disabled={outstandingBalance <= 0}
                  />
                </div>
              </div>

              {/* Deposit Method */}
              <Select
                label="Deposit method"
                value={depositMethod}
                onChange={e => setDepositMethod(e.target.value)}
                disabled={outstandingBalance <= 0}
              >
                <option value="">Select method...</option>
                {DEPOSIT_METHODS.map(m => (
                  <option key={m.value} value={m.value}>{m.label}</option>
                ))}
              </Select>

              {/* Notes */}
              <div className="fl">
                <label htmlFor="m-dep-notes">Notes <span className="opt">(optional)</span></label>
                <textarea
                  id="m-dep-notes"
                  value={notes}
                  onChange={e => setNotes(e.target.value)}
                  placeholder="Any additional details..."
                  rows={2}
                  disabled={outstandingBalance <= 0}
                />
              </div>

              {/* Receipt Photo */}
              <div className="fl">
                <label>Receipt photo <span className="opt">(optional)</span></label>
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/*"
                  onChange={handlePhotoCapture}
                  className="sr-only"
                  tabIndex={-1}
                  aria-hidden="true"
                  disabled={outstandingBalance <= 0}
                />
                {photoPreview ? (
                  <div className="m-photo">
                    <img src={photoPreview} alt="Receipt" />
                    <button
                      type="button"
                      onClick={() => { setPhoto(null); if (fileInputRef.current) fileInputRef.current.value = ''; }}
                      className="m-photoremove"
                      aria-label="Remove receipt photo"
                    >
                      <span><XCircle aria-hidden="true" /></span>
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    disabled={outstandingBalance <= 0}
                    className="m-capture"
                  >
                    <Camera aria-hidden="true" />
                    <span>Tap to capture receipt</span>
                  </button>
                )}
              </div>

              {/* Submit Button */}
              <button
                type="button"
                onClick={handleSubmitDeposit}
                disabled={submitting || outstandingBalance <= 0}
                className="m-btn pri"
              >
                {submitting ? (
                  <>
                    <RefreshCw className="m-spin" aria-hidden="true" />
                    Submitting...
                  </>
                ) : (
                  <>
                    <Send aria-hidden="true" />
                    Submit deposit
                  </>
                )}
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
