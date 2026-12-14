import { useQuery } from '@tanstack/react-query';

import { versionQueryOptions } from '../api/queries';

/**
 * Sourced from `GET /v1/version`, never this package's own version: the backend
 * upgrades independently of the SPA. Shows a placeholder until the probe
 * answers rather than a guess. Shares `versionQueryOptions`' cache key with
 * HealthVersionPanel, so no extra request.
 */
export function ControlPlaneVersion() {
  const { data } = useQuery(versionQueryOptions);

  return (
    <span data-testid="sidebar-cp-version">
      control-plane {data ? `v${data.version}` : '—'}
    </span>
  );
}
