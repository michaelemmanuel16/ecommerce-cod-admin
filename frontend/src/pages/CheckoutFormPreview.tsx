import React, { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router-dom';
import { CheckoutForm } from '../components/public/CheckoutForm';
import { PublicCheckoutForm } from '../services/public-orders.service';
import { checkoutFormsService } from '../services/checkout-forms.service';
import { getStoreCurrency } from '../utils/format';

type PreviewMessage = {
  type: 'checkout-preview-update';
  patch: Partial<PublicCheckoutForm>;
};

const isPreviewMessage = (data: any): data is PreviewMessage =>
  data && data.type === 'checkout-preview-update' && data.patch && typeof data.patch === 'object';

// Minimal valid base used in create mode, where no form has been saved yet.
// The editor's streamed draft is merged on top, so these are just safe
// defaults that render until the first patch arrives. isActive/createdAt/
// updatedAt are persistence metadata the preview never reads, hence the cast.
const EMPTY_PREVIEW_BASE: Omit<PublicCheckoutForm, 'isActive' | 'createdAt' | 'updatedAt'> = {
  id: 0,
  productId: 0,
  name: '',
  slug: 'preview',
  fields: [],
  packages: [],
  upsells: [],
  country: 'GH',
  currency: '',
  regions: {},
};

/**
 * Admin-only preview route. Mounted inside the editor's preview iframe.
 * 1. Loads the persisted form via /preview-config (allows inactive forms).
 * 2. Listens for `checkout-preview-update` postMessages from the parent
 *    editor window and merges the patch into the rendered form data so
 *    in-flight unsaved edits show live without a save round-trip.
 */
export const CheckoutFormPreview: React.FC = () => {
  const { id: idParam } = useParams<{ id: string }>();
  const isCreateMode = idParam === 'new';
  const formId = isCreateMode ? null : idParam ? Number(idParam) : null;

  const [baseForm, setBaseForm] = useState<PublicCheckoutForm | null>(null);
  const [patch, setPatch] = useState<Partial<PublicCheckoutForm>>({});
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);

  useEffect(() => {
    // Create mode: no saved form to fetch — render the streamed draft over a
    // minimal base.
    if (isCreateMode) {
      setBaseForm({ ...EMPTY_PREVIEW_BASE, currency: getStoreCurrency() } as PublicCheckoutForm);
      setIsLoading(false);
      return;
    }
    if (formId === null || isNaN(formId)) {
      setError('Invalid preview URL');
      setIsLoading(false);
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const form = await checkoutFormsService.getCheckoutFormPreviewConfig(formId);
        if (!cancelled) setBaseForm(form as PublicCheckoutForm);
      } catch (err: any) {
        if (cancelled) return;
        console.error('Failed to load preview:', err);
        setError(err?.response?.data?.message || 'Failed to load preview');
      } finally {
        if (!cancelled) setIsLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [formId, isCreateMode]);

  // Listen for parent editor draft updates.
  useEffect(() => {
    const handler = (event: MessageEvent) => {
      if (event.source !== window.parent) return;
      if (event.origin !== window.location.origin) return;
      if (!isPreviewMessage(event.data)) return;
      setPatch(event.data.patch);
    };
    window.addEventListener('message', handler);
    // Tell parent we're ready so it can replay its current draft. The parent
    // is same-origin (admin app); pinning the target origin prevents the
    // handshake from leaking to a cross-origin embedding parent.
    window.parent?.postMessage(
      { type: 'checkout-preview-ready' },
      window.location.origin
    );
    return () => window.removeEventListener('message', handler);
  }, []);

  const merged = useMemo<PublicCheckoutForm | null>(() => {
    if (!baseForm) return null;
    return { ...baseForm, ...patch };
  }, [baseForm, patch]);

  if (isLoading) {
    return (
      <div className="min-h-screen bg-[#F4F7F6] flex items-center justify-center">
        <div className="text-center">
          <div className="inline-block animate-spin rounded-full h-10 w-10 border-b-2 border-[#0F5C55] mb-3" />
          <p className="text-sm text-[#4A5A57]">Loading preview…</p>
        </div>
      </div>
    );
  }

  if (error || !merged) {
    return (
      <div className="min-h-screen bg-[#F4F7F6] flex items-center justify-center p-8">
        <div className="max-w-sm w-full bg-white border border-red-200 text-red-800 rounded-[10px] p-4 text-sm">
          {error || 'Preview unavailable'}
        </div>
      </div>
    );
  }

  return (
    // `preview` makes "Place order" say "Preview only." and send nothing. This page imports no tracking code: pixels,
    // GA, TikTok, GTM and server events are started by PublicCheckout and EmbedCheckout, never from here.
    <CheckoutForm
      preview
      formData={merged}
      onSubmit={async () => {
        // Never reached: the preview does not submit.
      }}
    />
  );
};
