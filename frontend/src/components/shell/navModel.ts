import {
  LayoutGrid, Inbox, ShoppingBag, Users, FileText, MessageCircle, Package, Boxes, Truck, Wallet,
  Megaphone, BarChart3, Target, Trophy, UserCog, Workflow, Plug, Settings, Flag, History, PackageOpen,
  type LucideIcon,
} from 'lucide-react';
import type { NavCounts } from '../../services/nav.service';
import type { Resource, Action } from '../../types';

// The sidebar of docs/mockups/v2/products.html: Dashboard and Inbox, then Sell, Stock, Money, Team, Setup.
// An item shows when its key is in `menu` from /api/auth/me (no role lists here) AND its page exists (`to` is set).
// `to: null` means the page is not built yet: the item stays hidden, so the sidebar never links to a dead page.

export interface NavItem {
  key: string;
  label: string;
  icon: LucideIcon;
  to: string | null;
  /** Count shown as the coral pill. */
  count?: keyof NavCounts;
  /** Where a click on the pill goes, when not `to`: the list of the things it counts. */
  countTo?: string;
  /** Lit only on `to` itself, not on pages under it. */
  exact?: boolean;
  /**
   * Old page whose new home ships later: not an API menu key. It shows to the roles that could see it before
   * (the old Sidebar condition, or the route guard in App.tsx where it was not in the old Sidebar).
   * Remove the item when its replacement ships.
   */
  oldPageFor?: (role: string) => boolean;
  /** The permission the page itself needs to load its data. Without it the item is hidden, so the link never lands on a "no access" page. */
  needs?: [Resource, Action];
}

/** The same check as `usePermissions().can`. */
export type CanFn = (resource: Resource, action: Action) => boolean;

/** Owner, admin and manager: the roles that run the business. Same set as `usePermissions().isManager`. */
export const MANAGER_UP = ['super_admin', 'admin', 'manager'];
export const isManagerUp = (role: string): boolean => MANAGER_UP.includes(role);

/** Admin and super admin: the owner roles. */
export const isOwnerRole = (role: string): boolean => ['admin', 'super_admin'].includes(role);

export interface NavGroup {
  label?: string;
  items: NavItem[];
}

export const NAV_GROUPS: NavGroup[] = [
  {
    items: [
      { key: 'dashboard', label: 'Dashboard', icon: LayoutGrid, to: '/' },
      { key: 'inbox', label: 'Inbox', icon: Inbox, to: '/inbox', count: 'inbox' },
    ],
  },
  {
    label: 'Sell',
    items: [
      { key: 'orders', label: 'Orders', icon: ShoppingBag, to: '/orders', count: 'ordersPending' },
      { key: 'customers', label: 'Customers', icon: Users, to: '/customers' },
      { key: 'checkoutForms', label: 'Checkout forms', icon: FileText, to: '/checkout-forms' },
      { key: 'messages', label: 'Messages', icon: MessageCircle, to: '/messages' },
    ],
  },
  {
    label: 'Stock',
    items: [
      { key: 'products', label: 'Products', icon: Package, to: '/products' },
      { key: 'inventory', label: 'Inventory & stock', icon: Boxes, to: '/inventory' },
      { key: 'deliveries', label: 'Deliveries', icon: Truck, to: '/delivery-agents' }, // the Deliveries page (M4-T30); the route keeps its old path
      // The agent's own stock screen: replaced by the agent app (M10). The other roles use Inventory & stock; /agent-inventory sends them there (App.tsx).
      { key: 'agentInventory', label: 'Agent stock', icon: PackageOpen, to: '/agent-inventory', oldPageFor: (r) => r === 'delivery_agent' },
    ],
  },
  {
    label: 'Money',
    items: [
      { key: 'finance', label: 'Finance', icon: Wallet, to: '/finance', count: 'financeOpen', countTo: '/finance/findings' },
      { key: 'marketing', label: 'Marketing', icon: Megaphone, to: '/marketing' },
      { key: 'reports', label: 'Reports', icon: BarChart3, to: '/reports' },
      { key: 'earningsHistory', label: 'Earnings history', icon: History, to: '/earnings-history' },
    ],
  },
  {
    label: 'Team',
    items: [
      { key: 'targets', label: 'Targets', icon: Target, to: '/targets' },
      { key: 'leaderboard', label: 'Leaderboard', icon: Trophy, to: '/leaderboard' },
      { key: 'staff', label: 'Staff & roles', icon: UserCog, to: '/staff', needs: ['users', 'view'] },
    ],
  },
  {
    label: 'Setup',
    items: [
      { key: 'workflows', label: 'Workflows', icon: Workflow, to: '/workflows' },
      { key: 'connections', label: 'Connections', icon: Plug, to: '/connections' },
      { key: 'settings', label: 'Settings', icon: Settings, to: '/settings' },
      { key: 'setupNorthStar', label: 'Set up North Star', icon: Flag, to: '/onboarding' }, // the wizard resumes at its saved step; the menu drops it when step 6 is done
    ],
  },
];

/** Platform admins manage tenants, not a store: the same links the old sidebar showed them. */
export const PLATFORM_GROUP: NavGroup = {
  label: 'Platform admin',
  items: [
    { key: 'platform', label: 'Platform', icon: LayoutGrid, to: '/platform', exact: true },
    { key: 'platformTenants', label: 'Tenants', icon: Users, to: '/platform/tenants' },
    { key: 'platformBilling', label: 'Billing', icon: Wallet, to: '/platform/billing' },
    { key: 'platformAnnouncements', label: 'Announcements', icon: Megaphone, to: '/platform/announcements' },
  ],
};

/** One rule for sidebar and route guards: the item's key is in the `menu` from /api/auth/me, or (old page) its role rule. */
function itemVisible(item: NavItem, allowed: Set<string>, role: string, can?: CanFn): boolean {
  if (item.to === null) return false;
  if (can && item.needs && !can(...item.needs)) return false;
  return item.oldPageFor ? item.oldPageFor(role) : allowed.has(item.key);
}

/** Groups with only the items this person may see and that have a page. A group left empty is dropped. */
export function visibleGroups(menu: string[], role: string, can?: CanFn): NavGroup[] {
  const allowed = new Set(menu);
  return NAV_GROUPS
    .map((g) => ({ ...g, items: g.items.filter((i) => itemVisible(i, allowed, role, can)) }))
    .filter((g) => g.items.length > 0);
}

/**
 * Route guard (F-102): may this person open `pathname`? A page belongs to the nav item whose `to` it is or sits under
 * (/orders/12 -> Orders, /settings/billing -> Settings). The item must be visible in the menu. "/" and the person's own
 * home route are always open: they are where the person lands. A path no item owns is closed.
 */
export function canOpenPath(pathname: string, menu: string[], role: string, homeRoute: string | null, can?: CanFn): boolean {
  if (pathname === '/' || pathname === homeRoute) return true;
  const owner = NAV_GROUPS.flatMap((g) => g.items)
    .filter((i) => i.to && i.to !== '/' && isActive(i.to, pathname))
    .sort((a, b) => (b.to as string).length - (a.to as string).length)[0];
  return !!owner && itemVisible(owner, new Set(menu), role, can);
}

/** Active item: the route itself or a page under it (/orders/12 keeps Orders lit). "/" matches only itself. */
export function isActive(to: string, pathname: string): boolean {
  return to === '/' ? pathname === '/' : pathname === to || pathname.startsWith(`${to}/`);
}
