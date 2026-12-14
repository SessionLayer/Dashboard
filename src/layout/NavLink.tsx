import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';

/**
 * A router `Link` taking a plain-string `to`: the data-driven nav model
 * (`nav.ts`) can't satisfy TanStack Router's known-route union, so one cast
 * bridges them. The route tree still validates the target at runtime.
 */
export function NavLink({
  to,
  children,
  className = 'nav-link',
  onNavigate,
}: {
  to: string;
  children: ReactNode;
  className?: string;
  onNavigate?: () => void;
}) {
  return (
    <Link
      to={to}
      className={className}
      activeProps={{ className: `${className} nav-link-active` }}
      activeOptions={{ exact: to === '/' }}
      onClick={onNavigate}
    >
      {children}
    </Link>
  );
}
