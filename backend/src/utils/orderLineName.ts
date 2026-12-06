/**
 * The name an order line shows. An add-on (upsell) line points productId at its Source product, or at the main
 * product when the upsell is "Manual entry". Lines made from a Source product show that product's name; Manual
 * entry lines (and orders from before upsellSource existed) show the Headline kept in metadata.upsellName.
 */
export function orderLineName(
  i: { metadata?: unknown; product?: { name: string } | null },
  fallback = 'Unknown product'
): string {
  const meta = i.metadata as { upsellName?: string; upsellSource?: 'product' | 'manual' } | null | undefined;
  if (meta?.upsellSource === 'product' && i.product?.name) return i.product.name;
  return meta?.upsellName ?? i.product?.name ?? fallback;
}
