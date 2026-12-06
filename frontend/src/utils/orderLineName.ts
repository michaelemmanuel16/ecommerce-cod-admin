/**
 * The name an order line shows. An add-on (upsell) line points productId at its Source product, or at the main
 * product when the upsell is "Manual entry". Lines made from a Source product show that product's name; Manual
 * entry lines (and orders from before upsellSource existed) show the Headline kept in metadata.upsellName.
 */
export function orderLineName(
  i: {
    metadata?: { upsellName?: string; upsellSource?: 'product' | 'manual' } | null;
    product?: { name: string } | null;
  },
  fallback = 'Unknown product'
): string {
  if (i.metadata?.upsellSource === 'product' && i.product?.name) return i.product.name;
  return i.metadata?.upsellName ?? i.product?.name ?? fallback;
}
