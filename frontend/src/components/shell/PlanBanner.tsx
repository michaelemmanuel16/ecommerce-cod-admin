import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { billingService, type BillingPlan, type Subscription } from '../../services/billing.service';
import { limitNotice, trialNotice } from '../../utils/planNotice';
import { Button } from '../ui-v2';

const BILLING_PATH = '/settings?tab=billing';
const REFRESH_MS = 5 * 60 * 1000;

/**
 * Plan banners (F-108, MAN-61). For the owner only, who is the one that can open Billing. No hard lockout.
 * - `pending` (registered, never paid: recovers abandoned Paystack checkouts) or `past_due`.
 * - The trial: from day 5, and after it ends.
 * - The order limit: from 80%, and with the prices from 100%.
 */
export function PlanBanner() {
  const { pathname, search } = useLocation();
  const [data, setData] = useState<{ sub: Subscription; plans: BillingPlan[] } | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    const load = async () => {
      try {
        const sub = await billingService.getSubscription();
        // The plan list holds the next plan's price; most owners have no notice and do not need it.
        const needPlans = !!trialNotice(sub, []) || !!limitNotice(sub, []);
        const plans = needPlans ? await billingService.getPlans() : [];
        if (active) setData({ sub, plans });
      } catch {
        // best effort; never block the app
      }
    };
    load();
    // The app can stay open for days: a new count or a trial day shows without a reload.
    const interval = setInterval(load, REFRESH_MS);
    return () => { active = false; clearInterval(interval); };
  }, []);

  if (!data?.sub.plan) return null;
  const { sub, plans } = data;
  const { name, displayName: label } = data.sub.plan;
  const pending = sub.subscriptionStatus === 'pending';
  const paystack = sub.billingEnabled !== false;
  // The Billing tab shows the trial and the limit itself, in the same words.
  const onBilling = pathname === '/settings' && new URLSearchParams(search).get('tab') === 'billing';
  const trial = onBilling ? null : trialNotice(sub, plans);
  const limit = onBilling ? null : limitNotice(sub, plans);

  const resume = async () => {
    setBusy(true);
    try {
      const { authorizationUrl } = await billingService.startSubscription(name);
      window.location.href = authorizationUrl;
    } catch {
      setBusy(false);
    }
  };

  return (
    <>
      {(pending || sub.subscriptionStatus === 'past_due') && (
        <div className="banner plan" role="status">
          {pending ? (
            <span><b>Finish setting up.</b> Complete payment to activate {label}.</span>
          ) : (
            <span><b>Your last payment did not go through.</b> Update billing to keep {label}.</span>
          )}
          {pending && paystack ? (
            <Button size="mini" variant="primary" onClick={resume} disabled={busy}>
              {busy ? 'Redirecting to Paystack…' : 'Resume payment'}
            </Button>
          ) : (
            <Link className="mini pri" to={BILLING_PATH}>Open billing</Link>
          )}
        </div>
      )}
      {trial && trial.stage !== 'running' && (
        <div className={`banner ${trial.stage === 'ended' ? 'warning' : 'plan'}`} role="status">
          <span><b>{trial.title}</b> {trial.text}</span>
          <Link className="mini pri" to={BILLING_PATH}>Open billing</Link>
        </div>
      )}
      {limit && (
        <div className="banner warning" role="status">
          <span><b>{limit.title}</b> {limit.text}</span>
          <Link className="mini pri" to={BILLING_PATH}>Open billing</Link>
        </div>
      )}
    </>
  );
}
