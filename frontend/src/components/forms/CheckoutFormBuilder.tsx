import React, { useState, useEffect, useRef, forwardRef, useImperativeHandle } from 'react';
import { useForm } from 'react-hook-form';
import toast from 'react-hot-toast';
import { DragEndEvent } from '@dnd-kit/core';
import { arrayMove } from '@dnd-kit/sortable';
import { Tabs } from '../ui/Tabs';
import {
  CheckoutForm,
  CheckoutFormDesign,
  FieldType,
  FormField,
  FormType,
  ProductPackage,
  Upsell,
  PixelConfig,
} from '../../types/checkout-form';
import { Product } from '../../types';
import { checkoutFormsService, type PaymentOptions, type UpsellStats } from '../../services/checkout-forms.service';
import { getCountryByCurrency, getRegionsForCountry } from '../../utils/countries';
import { slugFromName, validateBasics } from '../../lib/checkoutBasics';
import { missingKeysMessage } from '../../lib/standardFields';
import { packageIssue, withComputedPrices } from '../../lib/packagePricing';
import { effectiveToggles } from '../../lib/paymentMatrix';
import { CAPI_MASK, pixelConfigError } from '../../lib/trackingRules';
import { NEW_FORM_FIELDS, withTownAndLandmark } from '../../lib/defaultFields';
import { useConfigStore } from '../../stores/configStore';
import { CheckoutBuilderProvider } from './builder/CheckoutBuilderContext';
import {
  BuilderFormValues,
  CheckoutBuilderContextValue,
} from './builder/checkoutBuilderContextValue';
import { BasicsTab } from './builder/BasicsTab';
import { FieldsTab } from './builder/FieldsTab';
import { createFieldOfType } from './builder/fieldTypes';
import { PackagesTab } from './builder/PackagesTab';
import { UpsellsTab } from './builder/UpsellsTab';
import { PaymentTab } from './builder/PaymentTab';
import { TrackingTab } from './builder/TrackingTab';
import { DesignTab } from './builder/DesignTab';
import { getStoreCurrency } from '../../utils/format';

export interface CheckoutFormBuilderHandle {
  submit: () => void;
}

interface CheckoutFormBuilderProps {
  /** Returns the saved form (an update) so the editor can take the real ids of new rows. */
  onSave: (form: Partial<CheckoutForm>) => Promise<CheckoutForm | void> | CheckoutForm | void;
  initialData?: CheckoutForm;
  products: Product[];
  onDirtyChange?: (dirty: boolean) => void;
  onSubmittingChange?: (submitting: boolean) => void;
  /**
   * Fires whenever the in-memory draft changes. Used by the editor page to
   * stream the current state into the live-preview iframe via postMessage.
   * Shape mirrors the public-checkout payload subset that the preview needs.
   */
  onDraftChange?: (draft: Record<string, any>) => void;
  /** Shows every tab with its inputs disabled (a role that may read the form but not change it). */
  readOnly?: boolean;
}

/** The regions a saved form offers: `regions.available`, or every region of its country when none are stored. */
const savedRegions = (form: CheckoutForm | undefined, all: string[]): string[] => {
  const stored = form?.regions as unknown;
  const list = Array.isArray(stored) ? stored : (stored as { available?: unknown } | null | undefined)?.available;
  return Array.isArray(list) && list.length > 0 ? list.filter((r): r is string => typeof r === 'string') : all;
};

/**
 * Keys the server sets on save; they are not part of what the admin edits. The unsaved check drops them at every depth,
 * so an item swapped for an identical one with a new id is not flagged as dirty. Do not give a future admin-editable
 * field one of these names.
 */
const SERVER_KEYS = new Set(['id', 'createdAt', 'updatedAt', 'formId']);

/** An upsell as the editor holds it: `quantity` is the UI copy of items.quantity. */
const hydrateUpsell = (u: Upsell): Upsell => ({ ...u, quantity: u.items?.quantity || 1, isActive: u.isActive !== false });

/** What the editor keeps of the saved Conversion API settings: the token itself never reaches the browser. */
const capiOf = (form: CheckoutForm | undefined) => ({
  stored: Boolean(form?.metaCapiAccessToken),
  pixelId: form?.pixelConfig?.facebookPixelId ?? '',
  testEventCode: form?.metaCapiTestEventCode ?? '',
});

/** Exactly one default package: the first one flagged, else the first. */
const withOneDefault = (list: ProductPackage[]): ProductPackage[] => {
  const at = list.findIndex((p) => p.isDefault);
  return list.map((p, i) => ({ ...p, isDefault: i === (at < 0 ? 0 : at) }));
};

const initialValues = (form: CheckoutForm | undefined): BuilderFormValues => ({
  name: form?.name || '',
  slug: form?.slug || '',
  productId: form?.productId || 0,
  description: form?.description || '',
  buttonColor: form?.styling?.buttonColor || '#0f172a',
  accentColor: form?.styling?.accentColor || '#f97316',
  redirectUrl: form?.redirectUrl || '',
  allowedOrigins: (form?.allowedOrigins || []).join('\n'),
  codEnabled: form?.codEnabled ?? true,
  paystackDepositEnabled: form?.paystackDepositEnabled ?? false,
  paystackFullEnabled: form?.paystackFullEnabled ?? false,
  depositPercent: form?.depositPercent ?? 50,
  // The saved token never reaches the browser; the server sends a mask, which stands for "keep the saved token".
  metaCapiAccessToken: form?.metaCapiAccessToken ? CAPI_MASK : '',
  metaCapiTestEventCode: form?.metaCapiTestEventCode || '',
});

/**
 * The fields the editor lists: the saved ones, plus City/Town and Nearest landmark when an older physical form never
 * saved them (the public form shows both, so the owner must be able to edit both). A digital form shows neither.
 */
const editorFields = (form?: { fields?: FormField[]; formType?: string } | null): FormField[] => {
  if (!form) return NEW_FORM_FIELDS;
  if (!form.fields) return NEW_FORM_FIELDS;
  return form.formType === 'digital' ? form.fields : withTownAndLandmark(form.fields);
};

export const CheckoutFormBuilder = forwardRef<CheckoutFormBuilderHandle, CheckoutFormBuilderProps>(({
  onSave,
  initialData,
  products,
  onDirtyChange,
  onSubmittingChange,
  onDraftChange,
  readOnly = false,
}, ref) => {
  const { register, handleSubmit, watch, setValue, reset, formState: { errors } } = useForm<BuilderFormValues>({
    defaultValues: initialValues(initialData),
  });

  const [fields, setFields] = useState<FormField[]>(editorFields(initialData));
  const [packages, setPackages] = useState<ProductPackage[]>(withOneDefault(initialData?.packages || []));
  const [upsells, setUpsells] = useState<Upsell[]>(initialData?.upsells?.map(hydrateUpsell) || []);
  const [upsellImages, setUpsellImages] = useState<Map<number, { file: File; preview: string }>>(new Map());
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [pixelConfig, setPixelConfig] = useState<PixelConfig>(initialData?.pixelConfig || {});
  const [design, setDesign] = useState<CheckoutFormDesign>(initialData?.design || {});
  const [showErrors, setShowErrors] = useState(false);
  const [payment, setPayment] = useState<{ data: PaymentOptions | null; failed: boolean }>({ data: null, failed: false });
  const [upsellStats, setUpsellStats] = useState<UpsellStats | null>(null);
  const [savedCapi, setSavedCapi] = useState(() => capiOf(initialData));

  // Read once per editor, not on every tab visit. Upsell numbers come from this form's orders, so a new form has none.
  const savedFormId = initialData?.id;
  useEffect(() => {
    let cancelled = false;
    checkoutFormsService
      .getPaymentOptions()
      .then((data) => !cancelled && setPayment({ data, failed: false }))
      .catch(() => !cancelled && setPayment({ data: null, failed: true }));
    if (savedFormId !== undefined) {
      checkoutFormsService
        .getUpsellStats(savedFormId)
        .then((s) => !cancelled && setUpsellStats(s))
        .catch(() => undefined);
    }
    return () => {
      cancelled = true;
    };
  }, [savedFormId]);

  // Country and currency come from the store and cannot be changed on a form (F-411). A saved form keeps its own.
  const storeCurrency = useConfigStore((st) => st.currency);
  const currency = initialData?.currency || storeCurrency || getStoreCurrency();
  const country = initialData?.country || getCountryByCurrency(currency);
  const allRegions = React.useMemo(() => getRegionsForCountry(country), [country]);
  // A new form starts with every region of the country selected (F-413).
  const [regions, setRegions] = useState<string[]>(() => savedRegions(initialData, allRegions));

  const initialDataId = initialData?.id;
  // Re-seed state if the parent swaps to a different form (rare in full-page mode, but covers it)
  useEffect(() => {
    if (initialData) {
      reset(initialValues(initialData));
      setRegions(savedRegions(initialData, allRegions));
      setFields(editorFields(initialData));
      setPackages(withOneDefault(initialData.packages || []));
      setUpsells(initialData.upsells?.map(hydrateUpsell) || []);
      setSavedCapi(capiOf(initialData));
      setPixelConfig(initialData.pixelConfig || {});
      setDesign(initialData.design || {});
    }
  }, [initialDataId, reset]);

  // Auto-generate slug from name (create mode only); read-only once the form is saved.
  const nameValue = watch('name');
  useEffect(() => {
    if (nameValue && !initialData) setValue('slug', slugFromName(nameValue));
  }, [nameValue, setValue, initialData]);

  // Cleanup preview URLs on unmount. Mirror the live Map into a ref so the
  // unmount cleanup sees the latest set, not the empty mount-time snapshot.
  const upsellImagesRef = useRef(upsellImages);
  upsellImagesRef.current = upsellImages;
  useEffect(() => {
    return () => {
      upsellImagesRef.current.forEach(({ preview }) => preview && URL.revokeObjectURL(preview));
    };
  }, []);

  // Dirty tracking — flip to true on the first state change after mount.
  // We can't depend on `watch()` because it returns a new object identity on
  // every render (even with no value change), which would fire this effect
  // and spuriously mark the form dirty on any parent re-render. Instead we
  // serialise the draft and compare against the previous snapshot.
  const name = watch('name');
  const description = watch('description');
  const productIdValue = watch('productId');
  const codEnabledValue = watch('codEnabled');
  const depositEnabledValue = watch('paystackDepositEnabled');
  const fullEnabledValue = watch('paystackFullEnabled');
  const depositPercentValue = watch('depositPercent');
  // Resolved product details so the live preview can render the product hero
  // from the draft alone — needed in create mode, where no saved form exists
  // yet to fetch the product from.
  const previewProduct = React.useMemo(() => {
    const p = products.find((x) => x.id === Number(productIdValue));
    if (!p) return undefined;
    return {
      id: p.id,
      name: p.name,
      description: p.description,
      price: p.price,
      imageUrl: p.imageUrl,
      isActive: p.isActive,
      productType: p.productType,
    };
  }, [products, productIdValue]);
  const formType: FormType = previewProduct?.productType === 'digital' ? 'digital' : 'physical';
  const productPrice = Number(previewProduct?.price) || 0;
  const toggles = effectiveToggles(formType, { cod: Boolean(codEnabledValue), deposit: Boolean(depositEnabledValue), full: Boolean(fullEnabledValue) });
  const draftPayload = React.useMemo(
    () => ({
      name,
      description,
      currency,
      country,
      productId: Number(productIdValue) || 0,
      product: previewProduct,
      fields,
      // Streamed so the State field's dropdown updates live when the country changes.
      regions: { available: regions },
      // Prices are worked out the way the save does it, so the preview shows what the buyer will pay.
      packages: withComputedPrices(packages, productPrice),
      // An off upsell is hidden on the public form, so it is hidden here too.
      upsells: upsells.filter((u) => u.isActive !== false).map((u) => ({ ...u, items: { quantity: u.quantity } })),
      design,
      pixelConfig,
      formType,
      codEnabled: toggles.cod,
      paystackDepositEnabled: toggles.deposit,
      paystackFullEnabled: toggles.full,
      depositPercent: depositPercentValue,
    }),
    [name, description, currency, country, productIdValue, previewProduct, productPrice, formType, fields, regions, packages, upsells, design, pixelConfig, toggles.cod, toggles.deposit, toggles.full, depositPercentValue]
  );
  const hasMountedRef = useRef(false);
  const lastSnapshotRef = useRef<string>('');
  useEffect(() => {
    // Server-owned keys are left out: saving recreates the packages, so the server sets new ids and dates. That is not an edit.
    const snapshot = JSON.stringify(draftPayload, (key, value) => (SERVER_KEYS.has(key) ? undefined : value));
    if (!hasMountedRef.current) {
      hasMountedRef.current = true;
      lastSnapshotRef.current = snapshot;
      onDraftChange?.(draftPayload);
      return;
    }
    if (snapshot === lastSnapshotRef.current) return;
    lastSnapshotRef.current = snapshot;
    onDirtyChange?.(true);
    onDraftChange?.(draftPayload);
  }, [draftPayload, onDirtyChange, onDraftChange]);

  // Field actions
  const handleFieldDragEnd = (event: DragEndEvent) => {
    const { active, over } = event;
    if (over && active.id !== over.id) {
      setFields((prev) => {
        const oldIndex = prev.findIndex((f) => f.id === active.id);
        const newIndex = prev.findIndex((f) => f.id === over.id);
        return arrayMove(prev, oldIndex, newIndex);
      });
    }
  };
  const addField = (type: FieldType) =>
    setFields([...fields, createFieldOfType(type)]);
  const updateField = (id: string, updated: FormField) =>
    setFields(fields.map((f) => (f.id === id ? updated : f)));
  const deleteField = (id: string) => setFields(fields.filter((f) => f.id !== id));

  // Package actions
  const addPackage = () => {
    const selectedProductId = watch('productId');
    const selectedProduct = products.find((p) => p.id === Number(selectedProductId));
    const productPrice = selectedProduct?.price || 0;
    setPackages(withOneDefault([
      ...packages,
      {
        id: -Date.now(),
        name: '',
        price: productPrice,
        quantity: 1,
        discountType: 'none',
        discountValue: 0,
        originalPrice: productPrice,
        productPrice,
        isPopular: false,
        isDefault: packages.length === 0,
        showHighlight: false,
        highlightText: '',
        showDiscount: true,
      },
    ]));
  };
  const updatePackage = (id: number, updated: ProductPackage) => {
    if (updated.isDefault) {
      setPackages(packages.map((p) => (p.id === id ? updated : { ...p, isDefault: false })));
    } else {
      setPackages(packages.map((p) => (p.id === id ? updated : p)));
    }
  };
  const deletePackage = (id: number) => setPackages(withOneDefault(packages.filter((p) => p.id !== id)));

  // Upsell actions
  const addUpsell = () =>
    setUpsells([
      ...upsells,
      { id: -Date.now(), name: '', price: 0, quantity: 1, isPopular: false, isActive: true },
    ]);
  const updateUpsell = (id: number, updated: Upsell) =>
    setUpsells(upsells.map((u) => (u.id === id ? updated : u)));
  const deleteUpsell = (id: number) => {
    const imageData = upsellImages.get(id);
    if (imageData?.preview) URL.revokeObjectURL(imageData.preview);
    setUpsellImages((prev) => {
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
    setUpsells(upsells.filter((u) => u.id !== id));
  };
  const handleUpsellImageSelect = (upsellId: number, file: File | null) => {
    if (!file) return;
    const preview = URL.createObjectURL(file);
    const existing = upsellImages.get(upsellId);
    if (existing?.preview) URL.revokeObjectURL(existing.preview);
    setUpsellImages((prev) => {
      const next = new Map(prev);
      next.set(upsellId, { file, preview });
      return next;
    });
  };
  const handleRemoveUpsellImage = (upsellId: number) => {
    const imageData = upsellImages.get(upsellId);
    if (imageData?.preview) URL.revokeObjectURL(imageData.preview);
    setUpsellImages((prev) => {
      const next = new Map(prev);
      next.delete(upsellId);
      return next;
    });
    const upsell = upsells.find((u) => u.id === upsellId);
    if (upsell) updateUpsell(upsellId, { ...upsell, imageUrl: undefined });
  };

  const onSubmit = async (data: BuilderFormValues) => {
    // The server applies the same rules and answers 400; these fail fast, in the owner's words, before the request.
    // A new form, or one that is on, cannot be saved without the fields an order needs (F-411).
    const problem =
      validateBasics(data) ?? (!initialData || initialData.isActive ? missingKeysMessage(fields, formType) : null);
    if (problem) {
      setShowErrors(true);
      toast.error(problem);
      return;
    }
    if (packages.length === 0) {
      alert('Please add at least one package. Packages define what products/quantities customers can purchase.');
      return;
    }
    const packageProblem = packages.map((p) => packageIssue(productPrice, p)).find(Boolean);
    const trackingProblem = pixelConfigError(pixelConfig);
    if (packageProblem || trackingProblem) {
      toast.error((packageProblem || trackingProblem) as string);
      return;
    }

    setIsSubmitting(true);
    onSubmittingChange?.(true);
    try {
      const uploadedUpsells = await Promise.all(
        upsells.map(async (upsell) => {
          let imageUrl = upsell.imageUrl;
          const imageData = upsellImages.get(upsell.id);
          if (imageData?.file) {
            try {
              imageUrl = await checkoutFormsService.uploadImage(imageData.file);
            } catch (error) {
              console.error('Failed to upload image for upsell:', upsell.name, error);
              alert(`Failed to upload image for "${upsell.name}". Please try again.`);
              throw error;
            }
          }
          return {
            // A saved upsell keeps its id, so saving updates it in place; a new one has a temporary negative id.
            id: upsell.id > 0 ? upsell.id : undefined,
            productId: upsell.productId,
            name: upsell.name,
            description: upsell.description,
            imageUrl,
            price: upsell.price,
            discountType: upsell.discountType || 'none',
            discountValue: upsell.discountValue || 0,
            originalPrice: upsell.originalPrice || upsell.price,
            isActive: upsell.isActive !== false,
            isPopular: upsell.isPopular,
            items: { quantity: upsell.quantity },
          };
        })
      );

      const formData: any = {
        name: data.name,
        slug: data.slug,
        productId: data.productId,
        description: data.description || '',
        fields,
        currency,
        regions: { available: regions },
        packages: withComputedPrices(packages, productPrice).map((pkg) => ({
          name: pkg.name,
          description: '',
          price: pkg.price,
          quantity: pkg.quantity,
          discountType: pkg.discountType || 'none',
          discountValue: pkg.discountValue || 0,
          originalPrice: pkg.originalPrice || pkg.price,
          isPopular: pkg.isPopular || false,
          isDefault: pkg.isDefault || false,
          showHighlight: pkg.showHighlight || false,
          highlightText: pkg.highlightText || null,
          showDiscount: pkg.showDiscount !== false,
        })),
        upsells: uploadedUpsells,
        // Styling mirrored from design.colors for backward-compat with the styling column
        // (not-null in schema). Phase 1 dropped styling from the public render path; this
        // keeps writes valid until the column is dropped in a follow-up migration.
        styling: {
          buttonColor: design.colors?.cta || data.buttonColor || '#0f172a',
          accentColor: design.colors?.surface || data.accentColor || '#f97316',
        },
        design,
        pixelConfig: Object.values(pixelConfig).some((v) => v) ? pixelConfig : null,
        redirectUrl: data.redirectUrl?.trim() || null,
        allowedOrigins: data.allowedOrigins
          .split('\n')
          .map((o) => o.trim())
          .filter(Boolean),
        codEnabled: toggles.cod,
        paystackDepositEnabled: toggles.deposit,
        paystackFullEnabled: toggles.full,
        depositPercent: Number(data.depositPercent) || null,
        // Write-only secret: send only when the admin typed a new value (an
        // untouched field still holds the "••••••••" mask, which the server
        // treats as "keep existing"). An emptied field clears it.
        metaCapiAccessToken: data.metaCapiAccessToken?.trim() ?? '',
        metaCapiTestEventCode: data.metaCapiTestEventCode?.trim() || null,
      };

      const saved = await onSave(formData);
      // New rows now have their real ids: take them, or the next save would create them again.
      if (saved) {
        setPackages(withOneDefault(saved.packages || []));
        setUpsells(saved.upsells?.map(hydrateUpsell) || []);
      }
      // The typed token is gone from the screen once it is saved; only "Connected" stays.
      const sentToken = formData.metaCapiAccessToken as string;
      setValue('metaCapiAccessToken', sentToken ? CAPI_MASK : '');
      setSavedCapi({ stored: sentToken !== '', pixelId: pixelConfig.facebookPixelId ?? '', testEventCode: formData.metaCapiTestEventCode ?? '' });
      // Only revoke/clear after a successful save so a failed save can be
      // retried without re-uploading the images.
      upsellImages.forEach(({ preview }) => preview && URL.revokeObjectURL(preview));
      setUpsellImages(new Map());
      onDirtyChange?.(false);
      toast.success(initialData ? 'Checkout form saved' : 'Checkout form created');
    } catch (error) {
      // The API interceptor (services/api.ts) already shows an error toast with
      // the backend's specific message (e.g. a bad Allowed Domains entry), so
      // we don't duplicate it here — just log and let `finally` reset state.
      console.error('Failed to save checkout form:', error);
    } finally {
      setIsSubmitting(false);
      onSubmittingChange?.(false);
    }
  };

  useImperativeHandle(ref, () => ({
    submit: () => handleSubmit(onSubmit)(),
  }));

  const ctx: CheckoutBuilderContextValue = {
    register,
    watch,
    setValue,
    errors,
    fields,
    setFields,
    packages,
    setPackages,
    upsells,
    setUpsells,
    upsellImages,
    setUpsellImages,
    pixelConfig,
    setPixelConfig,
    design,
    setDesign,
    products,
    country,
    currency,
    formType,
    isEditing: Boolean(initialData),
    hasOrders: (initialData?._count?.submissions ?? 0) > 0,
    originalProductId: initialData?.productId ?? null,
    allRegions,
    regions,
    setRegions,
    showErrors,
    formId: initialData?.id ?? null,
    productPrice,
    paymentOptions: payment.data,
    paymentOptionsFailed: payment.failed,
    upsellStats,
    capiTokenStored: savedCapi.stored,
    trackingEnabled: initialData?.trackingEnabled !== false,
    savedCapi,
    addField,
    updateField,
    deleteField,
    handleFieldDragEnd,
    addPackage,
    updatePackage,
    deletePackage,
    addUpsell,
    updateUpsell,
    deleteUpsell,
    handleUpsellImageSelect,
    handleRemoveUpsellImage,
  };

  // A disabled fieldset disables every input and button inside a tab; the tab buttons themselves stay usable.
  const tab = (node: React.ReactNode) => (readOnly ? <fieldset disabled className="m-0 min-w-0 border-0 p-0">{node}</fieldset> : node);

  return (
    <CheckoutBuilderProvider value={ctx}>
      <form
        onSubmit={handleSubmit(onSubmit)}
        className="space-y-4"
        aria-busy={isSubmitting}
      >
        <Tabs
          compact
          tabs={[
            { id: 'basics', label: 'Basics', content: tab(<BasicsTab />) },
            {
              id: 'fields',
              label: (
                <>
                  Fields{' '}
                  {fields.length > 0 && (
                    <span>{fields.length}</span>
                  )}
                </>
              ),
              content: tab(<FieldsTab />),
            },
            {
              id: 'packages',
              label: (
                <>
                  Packages{' '}
                  {packages.length > 0 && (
                    <span>{packages.length}</span>
                  )}
                </>
              ),
              content: tab(<PackagesTab />),
            },
            {
              id: 'upsells',
              label: (
                <>
                  Upsells{' '}
                  {upsells.length > 0 && (
                    <span>{upsells.length}</span>
                  )}
                </>
              ),
              content: tab(<UpsellsTab />),
            },
            { id: 'payment', label: 'Payment', content: tab(<PaymentTab />) },
            { id: 'tracking', label: 'Tracking', content: tab(<TrackingTab />) },
            { id: 'design', label: 'Design', content: tab(<DesignTab />) },
          ]}
          defaultTab="basics"
        />
      </form>
    </CheckoutBuilderProvider>
  );
});

CheckoutFormBuilder.displayName = 'CheckoutFormBuilder';
