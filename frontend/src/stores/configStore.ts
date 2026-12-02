import { create } from 'zustand';
import { adminService } from '../services/admin.service';
import { useAuthStore } from './authStore';

interface ConfigState {
    businessName: string;
    currency: string;
    /** The store's IANA time zone (Settings > Business). UTC until the config loads. */
    timeZone: string;
    /** The store's country name (picked at set-up), or '' when it is not known. */
    country: string;
    /** ISO2 code of that country, or '' . */
    countryCode: string;
    isLoading: boolean;
    /** True once the first fetch has finished (answer or error). The shell shows a skeleton until then, because the money formatter falls back to USD. */
    loaded: boolean;
    fetchConfig: (formSlug?: string, retries?: number) => Promise<void>;
    /** Back to the defaults. Sign out calls it, so the next person never sees the last store's name or currency. */
    reset: () => void;
}

const RETRY_MS = 3000;
const MAX_RETRIES = 5;

export const useConfigStore = create<ConfigState>((set, get) => ({
    businessName: 'COD Admin',
    currency: 'USD',
    timeZone: 'UTC',
    country: '',
    countryCode: '',
    isLoading: false,
    loaded: false,

    reset: () => set({ businessName: 'COD Admin', currency: 'USD', timeZone: 'UTC', country: '', countryCode: '', isLoading: false, loaded: false }),

    fetchConfig: async (formSlug, retries = 0) => {
        set({ isLoading: true });
        try {
            // Signed in: the tenant-scoped config, so the dashboard shows THIS tenant's
            // currency. Signed out: the public form page passes its form slug. Other
            // token-less pages have no tenant and keep the defaults.
            const isAuthenticated = Boolean(useAuthStore.getState().accessToken);
            let config;
            if (isAuthenticated) config = await adminService.getTenantConfig();
            else if (formSlug) config = await adminService.getPublicConfig(formSlug);
            else {
                set({ isLoading: false });
                return;
            }
            set({
                businessName: config.businessName || 'COD Admin',
                currency: config.currency || 'USD',
                timeZone: config.timeZone || 'UTC',
                country: config.country || '',
                countryCode: config.countryCode || '',
                isLoading: false,
                loaded: true,
            });
        } catch (error) {
            console.error('Failed to fetch config:', error);
            // A 429 is a pause, not an answer: keep the name and currency already here, and when there are none yet
            // ask again shortly instead of settling on "COD Admin" and a dollar sign.
            if ((error as { response?: { status?: number } })?.response?.status === 429 && !get().loaded && retries < MAX_RETRIES) {
                set({ isLoading: false });
                setTimeout(() => {
                    // Signed out while waiting: the retry would ask the tenant config of nobody.
                    if (!useAuthStore.getState().accessToken) return;
                    void get().fetchConfig(formSlug, retries + 1);
                }, RETRY_MS);
                return;
            }
            set({ isLoading: false, loaded: true });
        }
    },
}));
