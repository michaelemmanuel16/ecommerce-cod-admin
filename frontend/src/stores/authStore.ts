import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import type { User, LoginCredentials, UserPreferences, Permissions } from '../types';
import { authService, type LoginResponse } from '../services/auth.service';
import { usersService } from '../services/users.service';
import { connectSocket, disconnectSocket, getSocket } from '../services/socket';
import { useAnalyticsStore } from './analyticsStore';
import { useDeliveryAgentsStore } from './deliveryAgentsStore';
import { useCustomerRepsStore } from './customerRepsStore';
import { useOrdersStore } from './ordersStore';
import { useInboxStore } from './inboxStore';
import { clearBlockCache } from '../pages/financial/profit/useBlock';
import { clearMediaCache } from '../pages/messages/mediaCache';
import toast from 'react-hot-toast';

interface AuthState {
  user: User | null;
  accessToken: string | null;
  refreshToken: string | null;
  permissions: Permissions | null;
  /** From /api/auth/me. null until the first answer; the sidebar shows placeholders meanwhile. */
  menu: string[] | null;
  homeRoute: string | null;
  roles: Array<{ id: number | null; name: string }> | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  login: (credentials: LoginCredentials) => Promise<void>;
  /** Accept an invite link: choose a password and be signed in. */
  acceptInvite: (token: string, password: string) => Promise<void>;
  registerTenant: (data: { companyName: string; adminEmail: string; adminPassword: string; adminName: string; planName?: string }) => Promise<void>;
  logout: (showToast?: boolean) => void;
  setAccessToken: (token: string, refreshToken?: string) => void;
  /** Merge saved profile fields into the signed-in user, so the header shows them at once. */
  patchUser: (fields: Partial<User>) => void;
  updatePreferences: (preferences: UserPreferences) => Promise<void>;
  refreshPermissions: () => Promise<void>;
  setupPermissionListener: () => void;
  initSocket: () => void;
  needsOnboarding: () => boolean;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => {
      /** Sign in with the answer of a login-shaped call (login, accept-invite): store the session, greet, connect. */
      const applySession = async (call: () => Promise<LoginResponse>, greeting: (user: User) => string) => {
        set({ isLoading: true });
        try {
          const { user, tokens, permissions } = await call();
          clearBlockCache(); // a new person signing in must not see the last person's cached Finance answers
          clearMediaCache();
          set({
            user,
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
            permissions: permissions || null,
            // The menu of the last session must not outlive it: the sidebar waits for /me (refreshPermissions) so it never
            // draws a partial list from an old menu and the sign-in permissions.
            menu: null, homeRoute: null, roles: null,
            isAuthenticated: true,
            isLoading: false,
          });
          toast.success(greeting(user));
          connectSocket();
          get().initSocket();
        } catch (error) {
          set({ isLoading: false });
          throw error;
        }
      };

      return ({
      user: null,
      accessToken: null,
      refreshToken: null,
      permissions: null,
      menu: null,
      homeRoute: null,
      roles: null,
      isAuthenticated: false,
      isLoading: false,  // This should not be persisted

      login: async (credentials: LoginCredentials) => {
        await applySession(() => authService.login(credentials), (user) => `Welcome back, ${user.firstName} ${user.lastName}`);
      },

      acceptInvite: async (token: string, password: string) => {
        await applySession(() => authService.acceptInvite(token, password), (user) => `Welcome, ${user.firstName}`);
      },

      registerTenant: async (data) => {
        set({ isLoading: true });
        try {
          const { user, tokens } = await authService.registerTenant(data);
          clearBlockCache();
          clearMediaCache();
          set({
            user,
            accessToken: tokens.accessToken,
            refreshToken: tokens.refreshToken,
            permissions: null,
            menu: null, homeRoute: null, roles: null,
            isAuthenticated: true,
            isLoading: false,
          });
          toast.success(`Welcome, ${user.firstName}. Let's set up your company.`);
          connectSocket();
        } catch (error) {
          set({ isLoading: false });
          throw error;
        }
      },

      needsOnboarding: () => {
        const { user, isAuthenticated } = get();
        if (!isAuthenticated || !user) return false;
        if (user.isPlatformAdmin) return false;
        // Only admin/super_admin should see the tenant setup wizard
        if (user.role !== 'super_admin') return false;
        const prefs = user.preferences as any;
        return !prefs?.onboardingCompleted;
      },

      logout: (showToast = true) => {
        authService.logout().catch(console.error);
        set({
          user: null,
          accessToken: null,
          refreshToken: null,
          permissions: null,
          menu: null,
          homeRoute: null,
          roles: null,
          isAuthenticated: false,
        });
        disconnectSocket();
        useInboxStore.getState().stop(); // the next person to sign in must not see this count
        clearBlockCache(); // nor the cached Finance answers
        clearMediaCache();
        if (showToast) {
          toast.success('Logged out successfully');
        }
      },

      // The server rotates the refresh token on every refresh (M3-T23): keep the new one
      setAccessToken: (token: string, refreshToken?: string) => {
        set(refreshToken ? { accessToken: token, refreshToken } : { accessToken: token });
      },

      patchUser: (fields: Partial<User>) => {
        const current = get().user;
        if (current) set({ user: { ...current, ...fields } });
      },

      updatePreferences: async (preferences: UserPreferences) => {
        try {
          const updatedPreferences = await usersService.updateUserPreferences(preferences);
          const currentUser = get().user;
          if (currentUser) {
            set({
              user: {
                ...currentUser,
                preferences: updatedPreferences,
              },
            });
          }
        } catch (error) {
          console.error('Failed to update preferences:', error);
          throw error;
        }
      },

      refreshPermissions: async () => {
        try {
          const { user, isAuthenticated } = get();
          if (!isAuthenticated || !user) {
            return;
          }

          const { user: me, permissions, menu, homeRoute, roles } = await authService.getMe();
          // The sign-in answer has no display name or photo; /me does, so the menu, the sidebar and the greeting can use them.
          set({
            permissions: permissions || null, menu: menu ?? null, homeRoute: homeRoute ?? null, roles: roles ?? null,
            user: { ...user, displayName: me?.displayName ?? user.displayName, photoUrl: me?.photoUrl ?? user.photoUrl },
          });
        } catch (error) {
          console.error('[AuthStore] Failed to refresh permissions:', error);
        }
      },

      setupPermissionListener: () => {
        const socket = getSocket();
        if (!socket) {
          console.warn('[AuthStore] Socket not available for permission listener');
          return;
        }

        // Remove existing listener to prevent duplicates
        socket.off('permissions:updated');

        // Listen for permission updates from backend
        socket.on('permissions:updated', (event: { updatedRoles: string[]; timestamp: Date }) => {
          const { user, refreshPermissions } = get();

          if (!user) return;

          console.log('[AuthStore] Received permissions:updated event', event);

          // Check if current user's role was affected
          if (event.updatedRoles.includes(user.role)) {
            console.log('[AuthStore] User role affected, refreshing permissions...');

            // Refresh permissions immediately
            refreshPermissions();

            // Show notification to user
            toast.success('Your permissions have been updated', {
              duration: 5000,
              icon: '🔐',
            });
          }
        });

        console.log('[AuthStore] Permission listener setup complete');
      },

      initSocket: () => {
        let socketInstance = getSocket();
        if (!socketInstance) {
          socketInstance = connectSocket() || null;
        }

        if (!socketInstance) {
          console.warn('[AuthStore] Failed to initialize socket connection');
          return;
        }

        // Setup listeners for all stores
        get().setupPermissionListener();
        useAnalyticsStore.getState().setupSocketListeners();
        useDeliveryAgentsStore.getState().setupSocketListeners();
        useCustomerRepsStore.getState().setupSocketListeners();
        useOrdersStore.getState().setupSocketListeners();
        useInboxStore.getState().start();

        console.log('[AuthStore] All socket listeners initialized');
      },
      });
    },
    {
      name: 'auth-storage',
      partialize: (state) => ({
        user: state.user,
        accessToken: state.accessToken,
        refreshToken: state.refreshToken,
        permissions: state.permissions,
        menu: state.menu,
        homeRoute: state.homeRoute,
        roles: state.roles,
        isAuthenticated: state.isAuthenticated,
        // Exclude isLoading from persistence
      }),
    }
  )
);
