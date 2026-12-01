import React, { createContext, useContext } from 'react';
import { UseFormRegister, UseFormWatch, UseFormSetValue, FieldErrors } from 'react-hook-form';
import { CheckoutFormDesign, FieldType, FormField, FormType, ProductPackage, Upsell, PixelConfig } from '../../../types/checkout-form';
import { Product } from '../../../types';
import type { PaymentOptions, UpsellStats } from '../../../services/checkout-forms.service';

export interface BuilderFormValues {
  name: string;
  slug: string;
  productId: number;
  description: string;
  buttonColor: string;
  accentColor: string;
  redirectUrl: string;
  allowedOrigins: string; // newline-separated origins; split to string[] on save
  codEnabled: boolean;
  paystackDepositEnabled: boolean;
  paystackFullEnabled: boolean;
  depositPercent: number;
  metaCapiAccessToken: string;
  metaCapiTestEventCode: string;
}

export interface CheckoutBuilderContextValue {
  register: UseFormRegister<BuilderFormValues>;
  watch: UseFormWatch<BuilderFormValues>;
  setValue: UseFormSetValue<BuilderFormValues>;
  errors: FieldErrors<BuilderFormValues>;

  fields: FormField[];
  setFields: React.Dispatch<React.SetStateAction<FormField[]>>;

  packages: ProductPackage[];
  setPackages: React.Dispatch<React.SetStateAction<ProductPackage[]>>;

  upsells: Upsell[];
  setUpsells: React.Dispatch<React.SetStateAction<Upsell[]>>;

  upsellImages: Map<number, { file: File; preview: string }>;
  setUpsellImages: React.Dispatch<React.SetStateAction<Map<number, { file: File; preview: string }>>>;

  pixelConfig: PixelConfig;
  setPixelConfig: React.Dispatch<React.SetStateAction<PixelConfig>>;

  design: CheckoutFormDesign;
  setDesign: React.Dispatch<React.SetStateAction<CheckoutFormDesign>>;

  products: Product[];

  /** Store country and currency: read-only on a form (F-411). */
  country: string;
  currency: string;
  /** Follows the selected product; the server sets it on save (F-422). */
  formType: FormType;
  /** The form is already saved. The link is read-only from then on. */
  isEditing: boolean;
  /** The saved form has orders: a product change gets a warning. */
  hasOrders: boolean;
  /** The product the saved form had when it opened. */
  originalProductId: number | null;
  /** Regions of the country, and the ones this form offers (F-413). */
  allRegions: string[];
  regions: string[];
  setRegions: React.Dispatch<React.SetStateAction<string[]>>;
  /** Set after a failed save attempt: empty required fields then show their error. */
  showErrors: boolean;

  /** The saved form's id; null while the form is new. */
  formId: number | null;
  /** The chosen product's price: what a package's final price is worked out from. 0 until a product is chosen. */
  productPrice: number;
  /** Tenant payment settings for the Payment tab. null while loading or when they could not be loaded (`paymentOptionsFailed`). */
  paymentOptions: PaymentOptions | null;
  paymentOptionsFailed: boolean;
  /** Orders of the saved form and per upsell, for the "x% of buyers also buy this" hint. null for a new form or until loaded. */
  upsellStats: UpsellStats | null;
  /** The saved form holds a Conversion API token. The token itself never reaches the browser. */
  capiTokenStored: boolean;
  /** False when the server sends no events to Meta (staging, local): the test event is off. */
  trackingEnabled?: boolean;
  /** Pixel id and test event code as last saved: the test event uses these, not what is typed. */
  savedCapi: { pixelId: string; testEventCode: string };

  addField: (type: FieldType) => void;
  updateField: (id: string, updated: FormField) => void;
  deleteField: (id: string) => void;
  handleFieldDragEnd: (event: any) => void;

  addPackage: () => void;
  updatePackage: (id: number, updated: ProductPackage) => void;
  deletePackage: (id: number) => void;

  addUpsell: () => void;
  updateUpsell: (id: number, updated: Upsell) => void;
  deleteUpsell: (id: number) => void;
  handleUpsellImageSelect: (upsellId: number, file: File | null) => void;
  handleRemoveUpsellImage: (upsellId: number) => void;
}

export const CheckoutBuilderContext = createContext<CheckoutBuilderContextValue | null>(null);

export function useCheckoutBuilder(): CheckoutBuilderContextValue {
  const ctx = useContext(CheckoutBuilderContext);
  if (!ctx) throw new Error('useCheckoutBuilder must be used inside CheckoutBuilderProvider');
  return ctx;
}
