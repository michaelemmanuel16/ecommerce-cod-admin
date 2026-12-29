import { apiClient } from './api';
import { publicClient } from './public-orders.service';

export interface SystemConfig {
  id: string;
  businessName?: string;
  businessEmail?: string;
  businessPhone?: string;
  businessAddress?: string;
  supportWhatsapp?: string | null;
  contactPerson?: string | null;
  timeZone?: string;
  /** The store country (name and ISO2 code) the config endpoint adds for the signed-in caller; null when not known. */
  country?: string | null;
  countryCode?: string | null;
  taxId?: string;
  currency: string;
  operatingHours?: {
    [key: string]: { open: string; close: string; enabled: boolean };
  };
  smsProvider?: {
    provider: string;
    accountSid?: string;
    authToken?: string;
    phoneNumber?: string;
    senderId?: string;
    isEnabled?: boolean;
  };
  emailProvider?: {
    provider: string;
    apiKey?: string;
    fromEmail?: string;
    fromName?: string;
    smtpHost?: string;
    smtpPort?: number;
    smtpSecure?: boolean;
    smtpUser?: string;
  };
  whatsappProvider?: {
    accessToken?: string;
    phoneNumberId?: string;
    appSecret?: string;
    webhookVerifyToken?: string;
    isEnabled?: boolean;
    authMode?: 'manual' | 'oauth';
    wabaId?: string;
    oauthTokenExpiry?: string;
    oauthConnectedAt?: string;
    oauthVerifiedName?: string;
    oauthDisplayPhone?: string;
    oauthUserId?: string;
  };
  paystackProvider?: {
    publicKey?: string;
    secretKey?: string;
    mode?: 'test' | 'live';
    isEnabled?: boolean;
  };
  /** Slug of the current tenant — used to render the per-tenant Paystack webhook URL. */
  tenantSlug?: string | null;
  notificationTemplates?: {
    orderConfirmation?: { sms: string; email: string };
    outForDelivery?: { sms: string; email: string };
    delivered?: { sms: string; email: string };
    paymentReminder?: { sms: string; email: string };
  };
  rolePermissions?: any;
  createdAt: string;
  updatedAt: string;
}

/** Mirror of WABAPhoneNumber in backend/src/services/metaOAuthService.ts — keep in sync */
export interface WABAPhoneNumber {
  id: string;
  display_phone_number: string;
  verified_name: string;
  quality_rating: string;
  code_verification_status?: string;
}

export const adminService = {
  // System Configuration
  async getSystemConfig(): Promise<SystemConfig> {
    const response = await apiClient.get('/api/admin/settings');
    return response.data;
  },

  async getPublicConfig(formSlug: string): Promise<Pick<SystemConfig, 'businessName' | 'currency'> & Partial<Pick<SystemConfig, 'timeZone' | 'country' | 'countryCode'>>> {
    // Use publicClient (no auth interceptor) since this endpoint doesn't require auth.
    // Using apiClient here caused iframe embedding to break: stale tokens triggered
    // 401 → redirect to /login → X-Frame-Options blocked the iframe.
    // The backend needs the tenant: the form slug of the public page identifies it.
    const response = await publicClient.get('/api/admin/config', { params: { form: formSlug } });
    return response.data;
  },

  // Same shape as getPublicConfig, but authenticated so the backend resolves the
  // caller's tenant from the JWT and returns THEIR currency/business name.
  // Signed-in surfaces use this; the token-less public form page uses /config?form=<slug>.
  async getTenantConfig(): Promise<Pick<SystemConfig, 'businessName' | 'currency' | 'timeZone' | 'country' | 'countryCode'>> {
    // Read again right after a save (store set-up, Settings): never the answer kept from before it
    const response = await apiClient.get('/api/admin/config/me', { skipCache: true });
    return response.data;
  },

  async updateSystemConfig(data: Partial<SystemConfig>): Promise<SystemConfig> {
    const response = await apiClient.put('/api/admin/settings', data);
    return response.data;
  },

  async getWhatsAppStatus(): Promise<{
    configured?: boolean;
    enabled?: boolean;
    verifiedName?: string;
    displayPhoneNumber?: string;
    qualityRating?: string;
    error?: string;
  }> {
    const response = await apiClient.get('/api/whatsapp/status');
    return response.data;
  },

  // WhatsApp OAuth
  async initiateWhatsAppOAuth(): Promise<{ authUrl: string }> {
    const response = await apiClient.post('/api/whatsapp/oauth/initiate');
    return response.data;
  },

  async getWhatsAppOAuthPhones(): Promise<{ phones: WABAPhoneNumber[] }> {
    const response = await apiClient.get('/api/whatsapp/oauth/phones');
    return response.data;
  },

  async selectWhatsAppOAuthPhone(data: {
    phoneNumberId: string;
    displayPhone: string;
    verifiedName: string;
    wabaId?: string;
  }): Promise<{ success: boolean; verifiedName: string; displayPhone: string }> {
    const response = await apiClient.post('/api/whatsapp/oauth/select', data);
    return response.data;
  },

  async disconnectWhatsAppOAuth(): Promise<{ success: boolean }> {
    const response = await apiClient.delete('/api/whatsapp/oauth/disconnect');
    return response.data;
  },

  async checkWhatsAppOAuthEnabled(): Promise<{ enabled: boolean }> {
    const response = await apiClient.get('/api/whatsapp/oauth/enabled');
    return response.data;
  },

  // Operations Settings (M7-T21, F-1229)
  async getOperationsSettings(): Promise<OperationsSettings> {
    const response = await apiClient.get('/api/admin/settings/operations');
    return response.data;
  },

  async updateOperationsSettings(data: UpdateOperationsSettingsData): Promise<OperationsSettings> {
    const response = await apiClient.put('/api/admin/settings/operations', data);
    return response.data;
  },
};

export interface DayHours {
  open: string;
  close: string;
  enabled: boolean;
}

export interface OperatingHoursConfig {
  days?: Partial<Record<string, DayHours>>;
  queueWaitAlertMinutes?: number;
  firstCallTargetMinutes?: number;
  defaultDaysToPay?: number;
  lowStockCoverDays?: number;
  feeDifferencePercent?: number;
}

export interface OperationsSettings {
  operatingHours: OperatingHoursConfig | null;
  timeZone: string;
  queueWaitAlertMinutes: number;
  firstCallTargetMinutes: number;
  defaultDaysToPay: number;
  lowStockCoverDays: number;
  feeDifferencePercent: number;
}

export interface UpdateOperationsSettingsData {
  operatingHours?: OperatingHoursConfig;
  timeZone?: string;
  queueWaitAlertMinutes?: number;
  firstCallTargetMinutes?: number;
  defaultDaysToPay?: number;
  lowStockCoverDays?: number;
  feeDifferencePercent?: number;
}
