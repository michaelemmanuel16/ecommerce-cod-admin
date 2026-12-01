import React, { useEffect, useState } from 'react';
import { useSearchParams, useNavigate } from 'react-router-dom';
import { billingService } from '../services/billing.service';
import { CheckCircle2, Loader2, XCircle } from 'lucide-react';
import { Button } from '../components/ui-v2';
import { useV2Page } from '../components/shell/useV2Page';

/**
 * SaaS subscription callback (MAN-61) — Paystack redirects here after the
 * tenant pays. Verifies the transaction, binds the subscription, then returns to
 * the billing page. Mirrors the buyer PaymentCallback shape.
 */
export const SubscriptionCallback: React.FC = () => {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const [status, setStatus] = useState<'loading' | 'success' | 'failed'>('loading');
  const [message, setMessage] = useState('');
  useV2Page();

  useEffect(() => {
    const reference = searchParams.get('reference') || searchParams.get('trxref');
    if (!reference) {
      setStatus('failed');
      setMessage('No payment reference found.');
      return;
    }

    billingService
      .verifySubscription(reference)
      .then((res) => {
        if (res.status === 'active') {
          setStatus('success');
          // Brief confirmation, then back to billing where the live state shows.
          setTimeout(() => navigate('/settings/billing'), 1800);
        } else {
          setStatus('failed');
          setMessage('We could not confirm your subscription. Please try again.');
        }
      })
      .catch(() => {
        setStatus('failed');
        setMessage('Unable to verify your subscription. If you were charged, contact support.');
      });
  }, [searchParams, navigate]);

  return (
    <div className="cbwrap">
      <div className="card cbcard" role="status" aria-live="polite">
        {status === 'loading' && (
          <>
            <Loader2 className="cbicon spin" aria-hidden="true" />
            <h1>Activating your subscription</h1>
            <p>Please wait a moment...</p>
          </>
        )}

        {status === 'success' && (
          <>
            <CheckCircle2 className="cbicon ok" aria-hidden="true" />
            <h1>You're all set</h1>
            <p>Your plan is active. Taking you to billing...</p>
          </>
        )}

        {status === 'failed' && (
          <>
            <XCircle className="cbicon bad" aria-hidden="true" />
            <h1>Subscription issue</h1>
            <p>{message}</p>
            <Button variant="primary" onClick={() => navigate('/settings/billing')}>
              Back to billing
            </Button>
          </>
        )}
      </div>
    </div>
  );
};
