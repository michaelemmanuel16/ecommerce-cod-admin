import type { ReactNode } from 'react';
import { Navigate } from 'react-router-dom';
import { useAuthStore } from '../../stores/authStore';
import { Skeleton } from '../ui-v2';
import { canOpenPath } from './navModel';

/**
 * Legacy /m pages (retired in M10-T08). They need the same access as the agent stock page, which the menu decides.
 * While the first /api/auth/me answer (the menu) is not in, it waits: sending the person away on an empty menu
 * flashed the dashboard and lost the /m page after a reload.
 */
export function MobileGate({ children }: { children: ReactNode }) {
  const user = useAuthStore((s) => s.user);
  const menu = useAuthStore((s) => s.menu);
  const homeRoute = useAuthStore((s) => s.homeRoute);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);

  // Signed out: ProtectedRoute (outside this gate) sends them to the login page.
  if (!isAuthenticated) return <Navigate to="/login" replace />;
  if (!user || !menu) {
    return (
      <div aria-busy="true" aria-label="Loading">
        <Skeleton width={260} height={34} />
        <Skeleton height={120} className="skelcard" />
      </div>
    );
  }
  if (!canOpenPath('/agent-inventory', menu, user.role, homeRoute)) return <Navigate to="/" replace />;
  return <>{children}</>;
}
