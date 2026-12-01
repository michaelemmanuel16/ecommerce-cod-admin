import { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { ArrowLeft, Phone, MapPin, Camera, Check, X, AlertTriangle, RotateCcw } from 'lucide-react';
import { deliveriesService, DeliveryListItem, formatDeliveryAddress } from '../../services/deliveries.service';
import { ordersService } from '../../services/orders.service';
import { resizeImage } from '../../utils/imageResize';
import { currencySymbol, formatCurrency, storeDateTime } from '../../utils/format';
import { EmptyState, Input, Select, Skeleton } from '../../components/ui-v2';
import clsx from 'clsx';
import { OrderStatus, FailureReason } from '../../types';
import { ORDER_STATUS_LABELS } from '../../utils/orderStatus';

const FAILURE_REASONS: { value: FailureReason; label: string }[] = [
  { value: 'not_reachable', label: 'Customer not reachable' },
  { value: 'refused', label: 'Customer refused' },
  { value: 'wrong_address', label: 'Wrong address' },
  { value: 'other', label: 'Other' },
];
import toast from 'react-hot-toast';

const STEPS = [ORDER_STATUS_LABELS.ready_for_pickup, ORDER_STATUS_LABELS.out_for_delivery, ORDER_STATUS_LABELS.delivered];

function getStepIndex(status: string): number {
  if (status === 'ready_for_pickup') return 0;
  if (status === 'out_for_delivery') return 1;
  if (status === 'delivered') return 2;
  if (status === 'failed_delivery') return 1;
  return 0;
}

function StatusStepper({ status }: { status: string }) {
  const current = getStepIndex(status);
  const isFailed = status === 'failed_delivery';
  const isDone = status === 'delivered';

  return (
    <ol className="m-steps" aria-label="Delivery progress">
      {STEPS.map((step, i) => {
        const isActive = i <= current;
        const isFailedStep = isFailed && i === 1;
        const tone = isFailedStep ? 'bad' : isActive ? 'on' : '';
        return (
          <li key={step} className="m-step" aria-current={i === current ? 'step' : undefined}>
            <div className="m-stepmark">
              <div className={clsx('m-dot', tone)}>
                {isFailedStep ? <AlertTriangle aria-hidden="true" /> : isActive && (i < current || isDone) ? <Check aria-hidden="true" /> : i + 1}
              </div>
              <span className={clsx('m-steplabel', tone)}>{isFailedStep ? ORDER_STATUS_LABELS.failed_delivery : step}</span>
            </div>
            {i < STEPS.length - 1 && (
              <div className={clsx('m-rule', i < current && (isFailed && i === 0 ? 'bad' : 'on'))} />
            )}
          </li>
        );
      })}
    </ol>
  );
}

export default function MobileDeliveryDetail() {
  const { id, orderId } = useParams<{ id?: string; orderId?: string }>();
  const navigate = useNavigate();
  const [delivery, setDelivery] = useState<DeliveryListItem | null>(null);
  const [loading, setLoading] = useState(true);
  const [actionLoading, setActionLoading] = useState(false);

  // Complete sheet
  const [showCompleteSheet, setShowCompleteSheet] = useState(false);
  const [recipientName, setRecipientName] = useState('');
  const [codAmount, setCodAmount] = useState('');
  const [photo, setPhoto] = useState<File | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Derive preview URL from photo File via useMemo
  const photoPreview = useMemo(() => (photo ? URL.createObjectURL(photo) : null), [photo]);
  useEffect(() => {
    return () => {
      if (photoPreview) URL.revokeObjectURL(photoPreview);
    };
  }, [photoPreview]);

  // Failed sheet
  const [showFailedSheet, setShowFailedSheet] = useState(false);
  const [failReason, setFailReason] = useState('');
  const [reschedule, setReschedule] = useState(false);
  const [failureReason, setFailureReason] = useState<FailureReason>('not_reachable');

  const fetchDelivery = useCallback(async () => {
    if (!id && !orderId) return;
    try {
      const data = orderId
        ? await deliveriesService.getDeliveryByOrderId(orderId)
        : await deliveriesService.getDeliveryById(id!);
      setDelivery(data);
    } catch {
      toast.error('Failed to load delivery');
    } finally {
      setLoading(false);
    }
  }, [id, orderId]);

  useEffect(() => {
    fetchDelivery();
  }, [fetchDelivery]);

  const orderStatus = delivery?.order?.status || '';
  const customer = delivery?.order?.customer;
  const items = delivery?.order?.orderItems || [];
  const totalAmount = delivery?.order?.totalAmount || 0;

  const address = formatDeliveryAddress(delivery?.order);

  const handlePickup = async () => {
    if (!delivery?.order?.id) return;
    setActionLoading(true);
    try {
      await ordersService.updateOrderStatus(delivery.order.id, 'out_for_delivery' as OrderStatus);
      toast.success('Order picked up');
      await fetchDelivery();
    } catch {
      toast.error('Failed to update status');
    } finally {
      setActionLoading(false);
    }
  };

  const openCompleteSheet = () => {
    setRecipientName(customer ? `${customer.firstName} ${customer.lastName}` : '');
    setCodAmount(totalAmount.toFixed(2));
    setPhoto(null);
    setShowCompleteSheet(true);
  };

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

  const handleComplete = async () => {
    if (!delivery || !recipientName.trim()) {
      toast.error('Recipient name is required');
      return;
    }
    setActionLoading(true);
    try {
      let proofData = '';
      if (photo) {
        const result = await deliveriesService.uploadImage(photo, 'proofs');
        proofData = result.imageUrl;
      }
      const parsedAmount = parseFloat(codAmount);
      if (!parsedAmount || parsedAmount <= 0) {
        toast.error('Please enter a valid COD amount');
        setActionLoading(false);
        return;
      }
      await deliveriesService.completeDelivery(delivery.id, {
        codAmount: parsedAmount,
        proofType: photo ? 'photo' : 'otp',
        proofData,
        recipientName: recipientName.trim(),
      });
      toast.success('Delivery completed');
      setShowCompleteSheet(false);
      await fetchDelivery();
    } catch {
      toast.error('Failed to complete delivery');
    } finally {
      setActionLoading(false);
    }
  };

  const handleFailed = async () => {
    if (!delivery?.order?.id || !failReason.trim()) {
      toast.error('Please provide a reason');
      return;
    }
    setActionLoading(true);
    try {
      // D3: a reschedule is a failed attempt with reason `rescheduled`. The server sets the next attempt (tomorrow).
      await ordersService.updateOrderStatus(delivery.order.id, 'failed_delivery', failReason.trim(), {
        failureReason: reschedule ? 'rescheduled' : failureReason,
      });
      toast.success(reschedule ? 'Rescheduled for tomorrow' : 'Marked as failed');
      setShowFailedSheet(false);
      setFailReason('');
      setReschedule(false);
      setFailureReason('not_reachable');
      await fetchDelivery();
    } catch (error: any) {
      toast.error(error.response?.data?.error || 'Failed to update delivery');
    } finally {
      setActionLoading(false);
    }
  };

  if (loading) {
    return (
      <div className="m-body" aria-busy="true" aria-label="Loading">
        <Skeleton width={192} height={32} />
        <Skeleton height={80} />
        <Skeleton height={128} />
        <Skeleton height={192} />
      </div>
    );
  }

  if (!delivery) {
    return (
      <div className="m-pad">
        <EmptyState
          icon={<AlertTriangle />}
          title="Delivery not found"
          action={<button type="button" onClick={() => navigate('/m/deliveries')} className="btn">Go back</button>}
        />
      </div>
    );
  }

  return (
    <div className="m-detail">
      {/* Header */}
      <div className="m-detailhead">
        <button type="button" onClick={() => navigate('/m/deliveries')} className="m-back" aria-label="Back to deliveries">
          <ArrowLeft aria-hidden="true" />
        </button>
        <h1>Delivery #{delivery.order?.id || delivery.id}</h1>
      </div>

      <div className="m-body">
        {/* Status Stepper */}
        <div className="card m-block">
          <StatusStepper status={orderStatus} />
        </div>

        {/* Customer Info */}
        <div className="card m-block">
          <h2>Customer</h2>
          <p className="who">
            {customer ? `${customer.firstName} ${customer.lastName}` : 'Unknown'}
          </p>
          {customer?.phoneNumber && (
            <a href={`tel:${customer.phoneNumber}`} className="m-link">
              <Phone aria-hidden="true" /> {customer.phoneNumber}
            </a>
          )}
          {delivery.order?.deliveryAddress && (
            <a
              href={`https://maps.google.com/?q=${encodeURIComponent(address)}`}
              target="_blank"
              rel="noopener noreferrer"
              className="m-link"
            >
              <MapPin aria-hidden="true" /> {address}
            </a>
          )}
        </div>

        {/* Order Items */}
        {items.length > 0 && (
          <div className="card m-block">
            <h2>Order items</h2>
            <div className="m-items">
              {items.map(item => (
                <div key={item.id} className="m-item">
                  <span>
                    {item.product?.name || 'Item'} <small>×{item.quantity}</small>
                  </span>
                  <b className="num">{formatCurrency(item.totalPrice ?? item.unitPrice * item.quantity)}</b>
                </div>
              ))}
            </div>
            <div className="m-total">
              <span>COD total</span>
              <span className="num">{formatCurrency(totalAmount)}</span>
            </div>
          </div>
        )}

        {/* COD Total (when no items available) */}
        {items.length === 0 && totalAmount > 0 && (
          <div className="card m-block">
            <h2>Order</h2>
            <div className="m-item">
              <b>COD total</b>
              <b className="num">{formatCurrency(totalAmount)}</b>
            </div>
          </div>
        )}

        {/* Notes */}
        {(delivery.notes || delivery.order?.notes) && (
          <div className="card m-block">
            <h2>Notes</h2>
            <p>{delivery.notes || delivery.order?.notes}</p>
          </div>
        )}

        {/* Attempts */}
        {delivery.deliveryAttempts > 0 && (
          <div className="card m-block">
            <h2>Delivery attempts</h2>
            <p>{delivery.deliveryAttempts}</p>
          </div>
        )}

        {/* Status Banners */}
        {orderStatus === 'delivered' && (
          <div className="m-banner ok" role="status">
            <Check aria-hidden="true" />
            <div>
              <b>Delivery completed</b>
              <small>
                {delivery.actualDeliveryTime
                  ? `Completed ${storeDateTime(delivery.actualDeliveryTime)}`
                  : 'Successfully delivered'}
              </small>
            </div>
          </div>
        )}

        {orderStatus === 'failed_delivery' && (
          <div className="m-banner bad" role="status">
            <AlertTriangle aria-hidden="true" />
            <div>
              <b>Delivery failed</b>
              <small>
                {delivery.deliveryAttempts > 0 ? `${delivery.deliveryAttempts} attempt(s)` : 'Failed delivery'}
              </small>
            </div>
          </div>
        )}
      </div>

      {/* Action Buttons - Fixed above the tab bar */}
      {orderStatus === 'ready_for_pickup' && (
        <div className="m-actionbar">
          <button
            type="button"
            onClick={handlePickup}
            disabled={actionLoading}
            className="m-btn pri"
          >
            {actionLoading ? 'Updating...' : 'Pick up order'}
          </button>
        </div>
      )}

      {orderStatus === 'out_for_delivery' && (
        <div className="m-actionbar">
          <button
            type="button"
            onClick={() => { setFailReason(''); setReschedule(false); setShowFailedSheet(true); }}
            disabled={actionLoading}
            className="m-btn soft"
          >
            Failed
          </button>
          <button
            type="button"
            onClick={openCompleteSheet}
            disabled={actionLoading}
            className="m-btn pri"
          >
            Mark delivered
          </button>
        </div>
      )}

      {/* Complete Delivery Sheet */}
      {showCompleteSheet && (
        <>
          <div className="m-veil" onClick={() => !actionLoading && setShowCompleteSheet(false)} aria-hidden="true" />
          <div className="m-sheet" role="dialog" aria-modal="true" aria-label="Complete delivery">
            <div className="m-sheethead">
              <h2>Complete delivery</h2>
              <button type="button" onClick={() => !actionLoading && setShowCompleteSheet(false)} className="m-close" aria-label="Close">
                <X aria-hidden="true" />
              </button>
            </div>

            <div className="m-sheetbody m-form">
              {/* Photo Capture */}
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                onChange={handlePhotoCapture}
                className="sr-only"
                tabIndex={-1}
                aria-hidden="true"
              />
              {photoPreview ? (
                <div className="m-photo">
                  <img src={photoPreview} alt="Proof" />
                  <button type="button" onClick={() => setPhoto(null)} className="m-photoremove" aria-label="Remove photo">
                    <span><X aria-hidden="true" /></span>
                  </button>
                </div>
              ) : (
                <button type="button" onClick={() => fileInputRef.current?.click()} className="m-capture">
                  <Camera aria-hidden="true" /> Capture photo (optional)
                </button>
              )}

              {/* Recipient Name */}
              <Input
                label="Recipient name"
                type="text"
                value={recipientName}
                onChange={e => setRecipientName(e.target.value)}
                placeholder="Name of person receiving"
              />

              {/* COD Amount */}
              <div className="fl">
                <label htmlFor="m-cod-amount">COD amount collected</label>
                <div className="m-money">
                  <span aria-hidden="true">{currencySymbol()}</span>
                  <input
                    id="m-cod-amount"
                    type="number"
                    inputMode="decimal"
                    value={codAmount}
                    onChange={e => setCodAmount(e.target.value)}
                  />
                </div>
              </div>

              <button
                type="button"
                onClick={handleComplete}
                disabled={actionLoading || !recipientName.trim()}
                className="m-btn pri"
              >
                {actionLoading ? 'Completing...' : 'Confirm delivery'}
              </button>
            </div>
          </div>
        </>
      )}

      {/* Failed Delivery Sheet */}
      {showFailedSheet && (
        <>
          <div className="m-veil" onClick={() => !actionLoading && setShowFailedSheet(false)} aria-hidden="true" />
          <div className="m-sheet" role="dialog" aria-modal="true" aria-label="Report failed delivery">
            <div className="m-sheethead">
              <h2>Report failed delivery</h2>
              <button type="button" onClick={() => !actionLoading && setShowFailedSheet(false)} className="m-close" aria-label="Close">
                <X aria-hidden="true" />
              </button>
            </div>

            <div className="m-sheetbody m-form">
              <div className="fl">
                <label htmlFor="m-fail-reason">Reason</label>
                <textarea
                  id="m-fail-reason"
                  value={failReason}
                  onChange={e => setFailReason(e.target.value)}
                  rows={3}
                  placeholder="Why couldn't the delivery be completed?"
                />
              </div>

              {!reschedule && (
                <Select
                  label="Failure type"
                  value={failureReason}
                  onChange={e => setFailureReason(e.target.value as FailureReason)}
                >
                  {FAILURE_REASONS.map(r => (
                    <option key={r.value} value={r.value}>{r.label}</option>
                  ))}
                </Select>
              )}

              <button
                type="button"
                role="checkbox"
                aria-checked={reschedule}
                onClick={() => setReschedule(!reschedule)}
                className="m-check"
              >
                <span className={clsx('m-checkbox', reschedule && 'on')}>
                  {reschedule && <Check aria-hidden="true" />}
                </span>
                <RotateCcw size={16} aria-hidden="true" /> Reschedule for tomorrow
              </button>

              <button
                type="button"
                onClick={handleFailed}
                disabled={actionLoading || !failReason.trim()}
                className="m-btn bad"
              >
                {actionLoading ? 'Submitting...' : 'Submit'}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
