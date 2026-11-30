import { BadgeDollarSign, Bell, Clock, CreditCard, Flag, Gift, ListChecks, ShieldCheck, Store, UserRound, type LucideIcon } from 'lucide-react';
import type { Action, Resource } from '../../types';

export type SettingsTab =
  | 'profile' | 'security' | 'business' | 'operations' | 'currencies' | 'statuses' | 'notifications' | 'billing'
  | 'north-star' | 'rewards';

export interface TabAccess {
  can: (resource: Resource, action: Action) => boolean;
  isSuperAdmin: boolean;
  /** Manager level and above: the people who see Targets. */
  isManager?: boolean;
}

export interface TabDef {
  id: SettingsTab;
  label: string;
  icon: LucideIcon;
  /** Who sees the tab (F-1220). A tab with no access is hidden; its URL shows "No access". */
  visible: (a: TabAccess) => boolean;
  /** Who may save on the tab. A view-only person sees the fields and no Save button. */
  editable: (a: TabAccess) => boolean;
}

const everyone = () => true;
const owner = (a: TabAccess) => a.isSuperAdmin;
const viewSettings = (a: TabAccess) => a.can('settings', 'view');
const viewTargets = (a: TabAccess) => !!a.isManager && a.can('analytics', 'view');
const updateSettings = (a: TabAccess) => a.can('settings', 'update');

/**
 * The Settings sections in menu order. Later milestones add Operations by adding a row here.
 */
export const SETTINGS_TABS: TabDef[] = [
  { id: 'profile', label: 'Profile', icon: UserRound, visible: everyone, editable: everyone },
  { id: 'security', label: 'Security', icon: ShieldCheck, visible: everyone, editable: everyone },
  { id: 'business', label: 'Business details', icon: Store, visible: viewSettings, editable: updateSettings },
  { id: 'operations', label: 'Operations', icon: Clock, visible: viewSettings, editable: owner },
  { id: 'north-star', label: 'North Star & targets', icon: Flag, visible: viewTargets, editable: owner },
  { id: 'rewards', label: 'Rewards', icon: Gift, visible: viewSettings, editable: owner },
  { id: 'currencies', label: 'Currencies & FX', icon: BadgeDollarSign, visible: viewSettings, editable: updateSettings },
  { id: 'statuses', label: 'Order statuses', icon: ListChecks, visible: viewSettings, editable: updateSettings },
  { id: 'notifications', label: 'Notifications', icon: Bell, visible: everyone, editable: everyone },
  { id: 'billing', label: 'Billing & plans', icon: CreditCard, visible: owner, editable: owner },
];
