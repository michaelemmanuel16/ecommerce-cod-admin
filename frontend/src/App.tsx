import React, { Suspense, lazy, useEffect } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { useAuthStore } from './stores/authStore';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Shell } from './components/shell/Shell';
import { Toast } from './components/ui/Toast';
import { Loading } from './components/ui/Loading';
import { ToastProvider } from './components/ui-v2';
import { UpdatePrompt } from './components/pwa/UpdatePrompt';
import { AccessGate } from './components/shell/AccessGate';
import { isManagerUp } from './components/shell/navModel';
import { MobileGate } from './components/shell/MobileGate';
import { useConfigStore } from './stores/configStore';
import { isPlatformDomain, platformLoginPath } from './utils/platformDomain';
import { SaasRoute } from './components/auth/SaasRoute';
import { NotFound } from './pages/NotFound';

// Eager load authentication pages (critical path)
import { Login } from './pages/Login';
import { Register } from './pages/Register';
import { Onboarding } from './pages/Onboarding';
import { ForgotPassword } from './pages/ForgotPassword';
import { ResetPassword } from './pages/ResetPassword';
import { AcceptInvite } from './pages/AcceptInvite';
import { DynamicDashboard } from './pages/DynamicDashboard';
import { Dashboard } from './pages/Dashboard';
import { SettingsTabRedirect } from './pages/settings/SettingsTabRedirect';
import { WebhooksRedirect } from './pages/connections/WebhooksRedirect';
import { ProductEditRedirect } from './pages/products/ProductEditRedirect';
// Lazy load all other pages for better initial load performance
const Pricing = lazy(() => import('./pages/Pricing').then(m => ({ default: m.Pricing })));
const OrdersRoute = lazy(() => import('./pages/orders/OrdersRoute').then(m => ({ default: m.OrdersRoute })));
const Products = lazy(() => import('./pages/Products').then(m => ({ default: m.Products })));
const Customers = lazy(() => import('./pages/Customers').then(m => ({ default: m.Customers })));
const CustomerDetails = lazy(() => import('./pages/CustomerDetails').then(m => ({ default: m.CustomerDetails })));
const Deliveries = lazy(() => import('./pages/Deliveries').then(m => ({ default: m.Deliveries })));
const Financial = lazy(() => import('./pages/Financial').then(m => ({ default: m.Financial })));
const Findings = lazy(() => import('./pages/financial/Findings').then(m => ({ default: m.Findings })));
const Staff = lazy(() => import('./pages/Staff').then(m => ({ default: m.Staff })));
const Targets = lazy(() => import('./pages/Targets').then(m => ({ default: m.Targets })));
const Leaderboard = lazy(() => import('./pages/Leaderboard').then(m => ({ default: m.Leaderboard })));
const Marketing = lazy(() => import('./pages/Marketing').then(m => ({ default: m.Marketing })));
const Inbox = lazy(() => import('./pages/Inbox').then(m => ({ default: m.Inbox })));
const Reports = lazy(() => import('./pages/Reports').then(m => ({ default: m.Reports })));
const Workflows = lazy(() => import('./pages/Workflows').then(m => ({ default: m.Workflows })));
const WorkflowWizard = lazy(() => import('./pages/WorkflowWizard').then(m => ({ default: m.WorkflowWizard })));
const Settings = lazy(() => import('./pages/Settings').then(m => ({ default: m.Settings })));
const CheckoutForms = lazy(() => import('./pages/CheckoutForms').then(m => ({ default: m.CheckoutForms })));
const CheckoutFormEditor = lazy(() => import('./pages/CheckoutFormEditor').then(m => ({ default: m.CheckoutFormEditor })));
const CheckoutFormPreview = lazy(() => import('./pages/CheckoutFormPreview').then(m => ({ default: m.CheckoutFormPreview })));
const Connections = lazy(() => import('./pages/Connections').then(m => ({ default: m.Connections })));
const PublicCheckout = lazy(() => import('./pages/PublicCheckout').then(m => ({ default: m.PublicCheckout })));
const PaymentCallback = lazy(() => import('./pages/PaymentCallback').then(m => ({ default: m.PaymentCallback })));
// Dev-only design-system gallery. The DEV flag is replaced at build time, so production bundles drop the import.
const UiGallery = import.meta.env.DEV ? lazy(() => import('./pages/dev/UiGallery')) : null;
const RepShell = lazy(() => import('./pages/rep/RepShell'));
const RepTodayPage = lazy(() => import('./pages/rep/RepTodayPage'));
const RepQueuePage = lazy(() => import('./pages/rep/RepQueuePage'));
const RepInboxPage = lazy(() => import('./pages/rep/RepInboxPage'));
const RepOrdersPage = lazy(() => import('./pages/rep/RepOrdersPage'));
const RepEarningsPage = lazy(() => import('./pages/rep/RepEarningsPage'));
const RepNumbersPage = lazy(() => import('./pages/rep/RepNumbersPage'));
const RepCallPage = lazy(() => import('./pages/rep/RepCallPage'));
const EarningsHistory = lazy(() => import('./pages/EarningsHistory'));
const AgentMyInventory = lazy(() => import('./pages/AgentMyInventory'));
const Inventory = lazy(() => import('./pages/Inventory').then(m => ({ default: m.Inventory })));
const Messages = lazy(() => import('./pages/Messages').then(m => ({ default: m.Messages })));
const SubscriptionCallback = lazy(() => import('./pages/SubscriptionCallback').then(m => ({ default: m.SubscriptionCallback })));
const PlatformLogin = lazy(() => import('./pages/PlatformLogin').then(m => ({ default: m.PlatformLogin })));
const PlatformDashboard = lazy(() => import('./pages/PlatformDashboard').then(m => ({ default: m.PlatformDashboard })));
const PlatformTenants = lazy(() => import('./pages/PlatformTenants').then(m => ({ default: m.PlatformTenants })));
const PlatformTenantDetail = lazy(() => import('./pages/PlatformTenantDetail').then(m => ({ default: m.PlatformTenantDetail })));
const PlatformAnnouncements = lazy(() => import('./pages/PlatformAnnouncements').then(m => ({ default: m.PlatformAnnouncements })));
const PlatformBilling = lazy(() => import('./pages/PlatformBilling').then(m => ({ default: m.PlatformBilling })));

// Platform admin layout (sidebar + outlet for the platform subdomain tree)
const PlatformLayout = lazy(() => import('./components/layout/PlatformLayout').then(m => ({ default: m.PlatformLayout })));

// Mobile pages
const MobileLayout = lazy(() => import('./components/layout/MobileLayout').then(m => ({ default: m.MobileLayout })));
const MobileDeliveries = lazy(() => import('./pages/mobile/MobileDeliveries'));
const MobileDeliveryDetail = lazy(() => import('./pages/mobile/MobileDeliveryDetail'));
const MobileCollections = lazy(() => import('./pages/mobile/MobileCollections'));

// The Deliveries page under its plain word. The query stays, because links open one partner (?partner=, &open=fees).
const DeliveriesRedirect: React.FC = () => <Navigate to={{ pathname: '/delivery-agents', search: useLocation().search }} replace />;

// The agent's own stock screen. Everyone else who opens the old path lands on Inventory & stock (M4-T25).
const AgentInventoryRoute: React.FC = () => {
  const { user } = useAuthStore();
  if (user?.role === 'delivery_agent') {
    return <AgentMyInventory />;
  }
  return <Navigate to="/inventory" replace />;
};

const ProtectedRoute: React.FC<{ children: React.ReactNode; skipOnboardingCheck?: boolean }> = ({ children, skipOnboardingCheck }) => {
  const { isAuthenticated, needsOnboarding } = useAuthStore();
  const location = useLocation();
  if (!isAuthenticated) return <Navigate to="/login" />;
  if (!skipOnboardingCheck && needsOnboarding() && location.pathname !== '/onboarding') {
    return <Navigate to="/onboarding" replace />;
  }
  return <>{children}</>;
};

// Rep app gate: sales_rep and manager-up roles may open the rep app (F-750)
export const RepGate: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { user } = useAuthStore();
  if (!user) return null;
  const allowed = user.role === 'sales_rep' || isManagerUp(user.role);
  if (!allowed) {
    return <Navigate to="/" replace />;
  }
  return <>{children}</>;
};

// Wraps a platform admin page with guard + suspense for use in the tenant domain tree
const platformRoute = (Component: React.ComponentType) => (
  <PlatformGuard>
    <Suspense fallback={<Loading />}><Component /></Suspense>
  </PlatformGuard>
);

const PlatformGuard: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { isAuthenticated, user } = useAuthStore();

  if (!isAuthenticated || !user?.isPlatformAdmin) {
    return <Navigate to={platformLoginPath()} replace />;
  }

  return <>{children}</>;
};

// Owner, admin and manager see the owner Dashboard (M3-T41, F-210); the API trims the blocks a manager may not see.
// Finance clerk and stock keeper never get here: AccessGate sends "/" to their home. Call reps and delivery agents keep the
// old per-role dashboard (DynamicDashboard with salesRepConfig / deliveryAgentConfig) until the rep app (M7) and the agent
// app (M10) ship; the plan never leaves them on a placeholder.

// Platform admins have no tenant store — land them on the platform tree instead of
// the tenant dashboard. On the platform subdomain this never fires (separate router);
// on the main domain it keeps their landing consistent with their (platform-only) menu.
// F-750: a sales_rep never sees the staff shell.
const StaffShell: React.FC = () => {
  const { user } = useAuthStore();
  if (user?.role === 'sales_rep') return <Navigate to="/rep/today" replace />;
  return <Shell />;
};

const DashboardIndex: React.FC = () => {
  const { user } = useAuthStore();
  if (user?.isPlatformAdmin) return <Navigate to="/platform" replace />;
  if (user && isManagerUp(user.role)) return <Dashboard />;
  if (user?.role === 'sales_rep') return <Navigate to="/rep/today" replace />;
  return <DynamicDashboard />;
};

// "/m" is the delivery agent's mobile home. Owner roles that open it by hand go to their Dashboard.
const MobileIndex: React.FC = () => {
  const { user } = useAuthStore();
  if (user && isManagerUp(user.role)) return <Navigate to="/" replace />;
  if (user?.role === 'sales_rep') return <Navigate to="/rep/today" replace />;
  return <DynamicDashboard />;
};

const EarningsHistoryRoute: React.FC = () => {
  const { user } = useAuthStore();
  if (user?.role === 'sales_rep') {
    return <Navigate to="/rep/today" replace />;
  }
  return <EarningsHistory />;
};

function App() {
  const { isAuthenticated, refreshPermissions } = useAuthStore();
  const { fetchConfig } = useConfigStore();

  useEffect(() => {
    fetchConfig();

    if (isAuthenticated) {
      refreshPermissions();
      useAuthStore.getState().initSocket();
    }
  }, [isAuthenticated, refreshPermissions, fetchConfig]);

  // Platform subdomain — show only platform admin routes, wrapped in PlatformLayout
  if (isPlatformDomain()) {
    return (
      <ErrorBoundary>
        <BrowserRouter>
          <Routes>
            <Route path="/login" element={
              <Suspense fallback={<Loading />}><PlatformLogin /></Suspense>
            } />
            <Route
              path="/"
              element={
                <PlatformGuard>
                  <Suspense fallback={<Loading />}><PlatformLayout /></Suspense>
                </PlatformGuard>
              }
            >
              <Route index element={<Suspense fallback={<Loading />}><PlatformDashboard /></Suspense>} />
              <Route path="tenants" element={<Suspense fallback={<Loading />}><PlatformTenants /></Suspense>} />
              <Route path="tenants/:id" element={<Suspense fallback={<Loading />}><PlatformTenantDetail /></Suspense>} />
              <Route path="announcements" element={<Suspense fallback={<Loading />}><PlatformAnnouncements /></Suspense>} />
              <Route path="billing" element={<Suspense fallback={<Loading />}><PlatformBilling /></Suspense>} />
            </Route>
            <Route path="*" element={<Navigate to="/login" replace />} />
          </Routes>
          <Toast />
        </BrowserRouter>
      </ErrorBoundary>
    );
  }

  // Main tenant domain — full app
  return (
    <ErrorBoundary>
      <BrowserRouter>
        <Routes>
          {/* Public routes - no authentication required */}
          <Route path="/form/:slug" element={
            <Suspense fallback={<Loading />}>
              <PublicCheckout />
            </Suspense>
          } />
          <Route path="/pricing" element={
            <SaasRoute>
              <Suspense fallback={<Loading />}>
                <Pricing />
              </Suspense>
            </SaasRoute>
          } />
          {/* The slug path is what the checkout gives the provider; the bare path stays for older payment links. */}
          {['/checkout/payment/callback', '/checkout/payment/callback/:formSlug'].map((path) => (
            <Route key={path} path={path} element={
              <Suspense fallback={<Loading />}>
                <PaymentCallback />
              </Suspense>
            } />
          ))}
          {UiGallery && (
            <Route path="/dev/ui-v2" element={<Suspense fallback={<Loading />}><UiGallery /></Suspense>} />
          )}
          {/* Auth routes */}
          <Route path="/login" element={<Login />} />
          <Route path="/register" element={<SaasRoute><Register /></SaasRoute>} />
          <Route path="/forgot-password" element={<ForgotPassword />} />
          <Route path="/reset-password" element={<ResetPassword />} />
          <Route path="/accept-invite" element={<AcceptInvite />} />
          {/* Platform login on main domain — used by PlatformGuard redirect in local dev */}
          <Route path="/platform/login" element={
            <Suspense fallback={<Loading />}><PlatformLogin /></Suspense>
          } />
          <Route path="/onboarding" element={
            <ProtectedRoute skipOnboardingCheck>
              <Onboarding />
            </ProtectedRoute>
          } />
          {/* Admin-only preview route — bare shell so the editor iframe
              doesn't render the sidebar/header inside itself. Auth is
              enforced by the backend /preview-config endpoint. */}
          <Route element={<ProtectedRoute><AccessGate as="/checkout-forms" /></ProtectedRoute>}>
            <Route path="/checkout-forms/:id/preview" element={
              <Suspense fallback={<Loading />}><CheckoutFormPreview /></Suspense>
            } />
          </Route>
          {/* Mobile routes for delivery agents */}
          <Route
            path="/m"
            element={
              <ProtectedRoute>
                <MobileGate>
                  <Suspense fallback={<Loading />}>
                    <MobileLayout />
                  </Suspense>
                </MobileGate>
              </ProtectedRoute>
            }
          >
            <Route index element={<MobileIndex />} />
            <Route path="deliveries" element={
              <Suspense fallback={<Loading />}><MobileDeliveries /></Suspense>
            } />
            <Route path="deliveries/:id" element={
              <Suspense fallback={<Loading />}><MobileDeliveryDetail /></Suspense>
            } />
            <Route path="deliveries/order/:orderId" element={
              <Suspense fallback={<Loading />}><MobileDeliveryDetail /></Suspense>
            } />
            <Route path="inventory" element={
              <Suspense fallback={<Loading />}><AgentMyInventory /></Suspense>
            } />
            <Route path="collections" element={
              <Suspense fallback={<Loading />}><MobileCollections /></Suspense>
            } />
            {/* TODO: replace with mobile-optimized Settings. The new Settings is a v2 page, so it brings the v2 scope and toasts with it. */}
            <Route path="settings" element={
              <Suspense fallback={<Loading />}><ToastProvider><div className="v2"><Settings /></div></ToastProvider></Suspense>
            } />
          </Route>

          {/* Rep app routes (M7-T14, F-750) */}
          <Route
            path="/rep"
            element={
              <ProtectedRoute>
                <RepGate>
                  <Suspense fallback={<Loading />}>
                    <RepShell />
                  </Suspense>
                </RepGate>
              </ProtectedRoute>
            }
          >
            <Route index element={<Navigate to="/rep/today" replace />} />
            <Route path="today" element={<Suspense fallback={<Loading />}><RepTodayPage /></Suspense>} />
            <Route path="queue" element={<Suspense fallback={<Loading />}><RepQueuePage /></Suspense>} />
            <Route path="orders" element={<Suspense fallback={<Loading />}><RepOrdersPage /></Suspense>} />
            <Route path="earnings" element={<Suspense fallback={<Loading />}><RepEarningsPage /></Suspense>} />
            <Route path="numbers" element={<Suspense fallback={<Loading />}><RepNumbersPage /></Suspense>} />
            <Route path="inbox" element={<Suspense fallback={<Loading />}><RepInboxPage /></Suspense>} />
            {/* The chat is a panel now: old Conversations links land on the Inbox. */}
            <Route path="conversations/*" element={<Navigate to="/rep/inbox" replace />} />
            <Route path="call/:orderId" element={<Suspense fallback={<Loading />}><RepCallPage /></Suspense>} />
            {/* A rep has no Settings menu item; Profile and Security open here (same page, only the sections a rep may see). */}
            <Route path="account" element={<Suspense fallback={<Loading />}><ToastProvider><div className="v2"><Settings /></div></ToastProvider></Suspense>} />
          </Route>

          {/* Desktop routes */}
          <Route
            path="/"
            element={
              <ProtectedRoute>
                <StaffShell />
              </ProtectedRoute>
            }
          >
            <Route path="financial" element={<Navigate to="/finance" replace />} />
            {/* PRD ST-16: the Customer reps page is dropped; Staff & roles replaced it. Outside the guard so the redirect always runs; the guard then checks Staff. */}
            <Route path="customer-reps" element={<Navigate to="/staff" replace />} />
            {/* The Deliveries page lives at /delivery-agents; the plain word is the first thing people type. */}
            <Route path="deliveries" element={<DeliveriesRedirect />} />
            {/* The old Analytics page is gone (M3-T60): old links and bookmarks land on Reports. */}
            <Route path="analytics" element={<Navigate to="/reports" replace />} />
            {/* The old Webhooks page is the Webhooks tab of Connections (M9-T45). Outside the guard so the redirect always runs. */}
            <Route path="webhooks" element={<WebhooksRedirect />} />
            {/* Profile and Security for a person whose menu has no Settings item (manager, finance clerk, stock keeper). */}
            <Route path="account" element={<Suspense fallback={<Loading />}><Settings /></Suspense>} />
            {/* Every page below needs its menu item (F-102); platform pages use PlatformGuard instead. */}
            <Route element={<AccessGate />}>
            <Route index element={<DashboardIndex />} />
            <Route path="orders/:id?" element={
              <Suspense fallback={<Loading />}><OrdersRoute /></Suspense>
            } />
            <Route path="products" element={
              <Suspense fallback={<Loading />}><Products /></Suspense>
            } />
            {/* The product form is a drawer on the Products page (M4-T22): old links open it. */}
            <Route path="products/new" element={<Navigate to="/products?edit=new" replace />} />
            <Route path="products/:id/edit" element={<ProductEditRedirect />} />
            <Route path="inventory" element={
              <Suspense fallback={<Loading />}><Inventory /></Suspense>
            } />
            <Route path="customers" element={
              <Suspense fallback={<Loading />}><Customers /></Suspense>
            } />
            <Route path="customers/:id" element={
              <Suspense fallback={<Loading />}><CustomerDetails /></Suspense>
            } />
            <Route path="delivery-agents" element={
              <Suspense fallback={<Loading />}><Deliveries /></Suspense>
            } />
            <Route path="finance" element={
              <Suspense fallback={<Loading />}><Financial /></Suspense>
            } />
            <Route path="finance/findings" element={
              <Suspense fallback={<Loading />}><Findings /></Suspense>
            } />
            <Route path="marketing" element={
              <Suspense fallback={<Loading />}><Marketing /></Suspense>
            } />
            <Route path="inbox" element={
              <Suspense fallback={<Loading />}><Inbox /></Suspense>
            } />
            <Route path="reports" element={
              <Suspense fallback={<Loading />}><Reports /></Suspense>
            } />
            <Route path="staff" element={
              <Suspense fallback={<Loading />}><Staff /></Suspense>
            } />
            <Route path="targets" element={
              <Suspense fallback={<Loading />}><Targets /></Suspense>
            } />
            <Route path="leaderboard" element={
              <Suspense fallback={<Loading />}><Leaderboard /></Suspense>
            } />
            <Route path="workflows" element={
              <Suspense fallback={<Loading />}><Workflows /></Suspense>
            } />
            <Route path="workflows/new" element={
              <Suspense fallback={<Loading />}><WorkflowWizard /></Suspense>
            } />
            <Route path="workflows/:id" element={
              <Suspense fallback={<Loading />}><WorkflowWizard /></Suspense>
            } />
            <Route path="messages" element={
              <Suspense fallback={<Loading />}><Messages /></Suspense>
            } />
            <Route path="communications" element={<Navigate to="/messages" replace />} />
            <Route path="settings" element={
              <Suspense fallback={<Loading />}><Settings /></Suspense>
            } />
            {/* Billing is a Settings tab now (M3-T65); old links and the Paystack return land there. */}
            <Route path="settings/billing" element={<SettingsTabRedirect tab="billing" />} />
            <Route path="settings/billing/callback" element={
              <SaasRoute><Suspense fallback={<Loading />}><SubscriptionCallback /></Suspense></SaasRoute>
            } />
            <Route path="checkout-forms" element={
              <Suspense fallback={<Loading />}><CheckoutForms /></Suspense>
            } />
            <Route path="checkout-forms/new" element={
              <Suspense fallback={<Loading />}><CheckoutFormEditor /></Suspense>
            } />
            <Route path="checkout-forms/:id/edit" element={
              <Suspense fallback={<Loading />}><CheckoutFormEditor /></Suspense>
            } />
            <Route path="connections" element={
              <Suspense fallback={<Loading />}><Connections /></Suspense>
            } />
            <Route path="earnings-history" element={
              <Suspense fallback={<Loading />}><EarningsHistoryRoute /></Suspense>
            } />
            </Route>
            <Route path="agent-inventory" element={
              <Suspense fallback={<Loading />}><AgentInventoryRoute /></Suspense>
            } />
            <Route path="platform" element={platformRoute(PlatformDashboard)} />
            <Route path="platform/tenants" element={platformRoute(PlatformTenants)} />
            <Route path="platform/tenants/:id" element={platformRoute(PlatformTenantDetail)} />
            <Route path="platform/announcements" element={platformRoute(PlatformAnnouncements)} />
            <Route path="platform/billing" element={platformRoute(PlatformBilling)} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </BrowserRouter>
      <Toast />
      <UpdatePrompt />
    </ErrorBoundary>
  );
}

export default App;
