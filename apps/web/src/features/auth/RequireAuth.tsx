import { Navigate, Outlet, useLocation } from 'react-router';
import { FullPageLoader } from '@/components/app/common';
import { Button } from '@/components/ui/button';
import { toApiError } from '@/services/http';
import { isMfaEnrollmentError, useMe } from './api';

/**
 * Gate for every signed-in route. No session sends the user to /login with the current URL as
 * `next`; a session that must enroll in MFA goes to the enrollment page.
 */
export function RequireAuth() {
  const location = useLocation();
  const { data: me, isPending, error, refetch } = useMe();

  if (isPending) return <FullPageLoader />;
  if (error && isMfaEnrollmentError(error)) return <Navigate to="/login/mfa-enroll" replace />;
  if (error) {
    return (
      <div className="grid min-h-svh place-items-center px-4">
        <div role="alert" className="max-w-sm text-center">
          <h1 className="text-[22px] leading-7 font-semibold">Can't load your account</h1>
          <p className="mt-2 text-text-muted">{toApiError(error).message}</p>
          <Button className="mt-4" onClick={() => void refetch()}>
            Try again
          </Button>
        </div>
      </div>
    );
  }
  if (me?.mustEnrollMfa) return <Navigate to="/login/mfa-enroll" replace />;
  if (!me) {
    const next = `${location.pathname}${location.search}`;
    const to = next === '/' ? '/login' : `/login?next=${encodeURIComponent(next)}`;
    return <Navigate to={to} replace />;
  }
  return <Outlet />;
}
