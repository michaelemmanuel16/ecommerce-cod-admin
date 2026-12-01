import { Link, useNavigate } from 'react-router-dom';
import { useAuthStore } from '../../stores/authStore';
import { useConfigStore } from '../../stores/configStore';
import { photoSrc } from '../../utils/photoSrc';
import { accountName, initials } from '../../utils/people';
import { platformLoginPath } from '../../utils/platformDomain';
import { usePopover } from './usePopover';

/** Where Profile and Security open: Settings for who has it in their menu, else the page of their own app (a rep and a delivery agent have their own shell). */
export function accountPath(role: string | undefined, menu: string[] | null): string {
  if (role === 'sales_rep') return '/rep/account';
  if (role === 'delivery_agent') return '/m/settings';
  return menu?.includes('settings') ? '/settings' : '/account';
}

/** The avatar and its menu (F-104): Profile, Security, Sign out. Profile and Security open those Settings tabs. */
export function UserMenu() {
  const navigate = useNavigate();
  const user = useAuthStore((s) => s.user);
  const roles = useAuthStore((s) => s.roles);
  const menu = useAuthStore((s) => s.menu);
  const account = accountPath(user?.role, menu);
  const { open, toggle, close, wrapRef, triggerRef } = usePopover();

  const signOut = () => {
    close();
    const toPlatform = user?.isPlatformAdmin;
    // logout() clears the tokens and sends POST /api/auth/logout; a failed request does not block it.
    useAuthStore.getState().logout();
    useConfigStore.getState().reset();
    navigate(toPlatform ? platformLoginPath() : '/login');
  };

  return (
    <div className="popwrap" ref={wrapRef}>
      <button
        type="button"
        ref={triggerRef}
        className="avatar"
        onClick={toggle}
        aria-label="Account menu"
        aria-haspopup="menu"
        aria-expanded={open}
      >
        {user?.photoUrl ? <img src={photoSrc(user.photoUrl)} alt="" className="avatar-img" /> : initials(user ? accountName(user) : '')}
      </button>
      {open && (
        <div className="sx-menu" role="menu">
          <div className="sx-who">
            <b>{user ? accountName(user) : ''}</b>
            <small>{roles?.map((r) => r.name).join(' · ')}</small>
          </div>
          <Link to={`${account}?tab=profile`} role="menuitem" onClick={close}>Profile</Link>
          <Link to={`${account}?tab=security`} role="menuitem" onClick={close}>Security</Link>
          <button type="button" role="menuitem" onClick={signOut}>Sign out</button>
        </div>
      )}
    </div>
  );
}
