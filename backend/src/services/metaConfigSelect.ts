/**
 * The Prisma selects behind the Meta config lookup (D2). Kept apart from metaCapiService so an order read can
 * include them at module load, even in a test that mocks metaCapiService.
 */

export const CONFIG_FORM_SELECT = {
  id: true,
  productId: true,
  currency: true,
  country: true,
  pixelConfig: true,
  metaCapiAccessToken: true,
  metaCapiTestEventCode: true,
} as const;

/** The order relations `metaConfigFromOrder` reads. Select this in any order read that goes on to resolve the config. */
export const META_CONFIG_ORDER_SELECT = {
  formSubmissions: {
    orderBy: { createdAt: 'desc' },
    take: 1,
    select: { form: { select: CONFIG_FORM_SELECT } },
  },
  webhookConfig: { select: { trackingForm: { select: CONFIG_FORM_SELECT } } },
} as const;
