import { useState } from 'react';
import { Outlet, NavLink, useNavigate } from 'react-router-dom';
import { Home, Truck, Package, Menu, X, Wallet, Settings, LogOut, Zap, Moon, Sun, type LucideIcon } from 'lucide-react';
import clsx from 'clsx';
import { useAuthStore } from '../../stores/authStore';
import { useTheme } from '../../hooks/useTheme';

const tabs = [
  { to: '/m/', icon: Home, label: 'Dashboard' },
  { to: '/m/deliveries', icon: Truck, label: 'Deliveries' },
  { to: '/m/inventory', icon: Package, label: 'Inventory' },
] as const;

/** The delivery agent's phone frame: a top bar, the page, a bottom tab bar and the More sheet. v2 look, 44px tap targets. */
export function MobileLayout() {
  const [moreOpen, setMoreOpen] = useState(false);
  const { user, logout } = useAuthStore();
  const navigate = useNavigate();
  // The same switch as the desktop top bar: data-theme on <html>, saved in the same key
  const [theme, toggleTheme] = useTheme();

  const handleLogout = () => {
    logout();
    navigate('/login');
  };

  return (
    <div className="v2 mlayout">
      {/* Top header */}
      <header className="m-top">
        <div className="brand">
          <div className="logo"><Zap aria-hidden="true" /></div>
          <b>COD Agent</b>
        </div>
        <div className="avatar" aria-hidden="true">
          {/* User has no `name` field, so this always falls back to 'A' (typed cast keeps runtime unchanged). */}
          {(user as ({ name?: string } | null))?.name?.charAt(0)?.toUpperCase() || 'A'}
        </div>
      </header>

      {/* Page content */}
      <main className="m-main">
        <Outlet />
      </main>

      {/* Bottom tab bar */}
      <nav className="m-tabs" aria-label="Agent app">
        {tabs.map(({ to, icon: Icon, label }) => (
          <NavLink
            key={to}
            to={to}
            end={to === '/m/'}
            className={({ isActive }) => clsx('m-tab', isActive && 'on')}
          >
            <Icon aria-hidden="true" />
            <span>{label}</span>
          </NavLink>
        ))}
        <button type="button" onClick={() => setMoreOpen(true)} className="m-tab">
          <Menu aria-hidden="true" />
          <span>More</span>
        </button>
      </nav>

      {/* More slide-up menu */}
      {moreOpen && (
        <>
          <div className="m-veil" onClick={() => setMoreOpen(false)} aria-hidden="true" />
          <div className="m-sheet" role="dialog" aria-modal="true" aria-label="More">
            <div className="m-sheethead">
              <h2>More</h2>
              <button type="button" onClick={() => setMoreOpen(false)} className="m-close" aria-label="Close">
                <X aria-hidden="true" />
              </button>
            </div>
            <div className="m-menu">
              <MoreItem
                icon={Wallet}
                label="Collections"
                onClick={() => { setMoreOpen(false); navigate('/m/collections'); }}
              />
              <MoreItem
                icon={Settings}
                label="Settings"
                onClick={() => { setMoreOpen(false); navigate('/m/settings'); }}
              />
              <MoreItem
                icon={theme === 'dark' ? Sun : Moon}
                label={theme === 'dark' ? 'Light mode' : 'Dark mode'}
                onClick={toggleTheme}
              />
              <hr />
              <MoreItem
                icon={LogOut}
                label="Logout"
                onClick={handleLogout}
                danger
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function MoreItem({ icon: Icon, label, onClick, danger }: {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button type="button" onClick={onClick} className={clsx('m-menuitem', danger && 'bad')}>
      <Icon aria-hidden="true" />
      <span>{label}</span>
    </button>
  );
}
