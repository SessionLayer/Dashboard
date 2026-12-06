import { Navigate } from '@tanstack/react-router';
import { useState } from 'react';

import { Button } from '../ui/Button';
import { useAuth } from './AuthContext';

export function LoginPage() {
  const { status, configured, login } = useAuth();
  const [error, setError] = useState<string | undefined>(undefined);
  const [busy, setBusy] = useState(false);

  if (status === 'authenticated') {
    return <Navigate to="/" />;
  }

  const onSignIn = () => {
    setError(undefined);
    setBusy(true);
    login().catch((e: unknown) => {
      setError(e instanceof Error ? e.message : 'Sign-in failed');
      setBusy(false);
    });
  };

  return (
    <div className="login-screen">
      <div className="login-wrap">
        <div className="login-brand-row">
          <span className="login-logo" aria-hidden="true">
            &gt;_
          </span>
          <div>
            <div className="login-brand-name">SessionLayer</div>
            <div className="login-env">control plane</div>
          </div>
        </div>
        <section className="login-card" aria-labelledby="login-title">
          <h1 id="login-title" className="login-title">
            Sign in to the Control Plane
          </h1>
          <p className="login-subtitle">
            Human access is federated through your identity provider.
          </p>
          {configured ? (
            <Button variant="primary" onClick={onSignIn} disabled={busy}>
              {busy ? 'Redirecting…' : 'Continue with SSO (OIDC)'}
            </Button>
          ) : (
            <p className="error" role="alert">
              OIDC is not configured. Set <code>SL_OIDC_ISSUER</code> (or{' '}
              <code>SL_OIDC_AUTHORIZE_ENDPOINT</code> and{' '}
              <code>SL_OIDC_TOKEN_ENDPOINT</code>) in the Dashboard
              container&apos;s environment and restart it;{' '}
              <code>SL_OIDC_CLIENT_ID</code> names the client if it is not{' '}
              <code>sessionlayer-dashboard</code>.
            </p>
          )}
          {error !== undefined && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
        </section>
        <p className="login-footnote">
          Machine consumers authenticate at{' '}
          <code className="mono">/v1/oauth2/token</code> with private_key_jwt
          (or a client secret). OTP and pinned-key shortcuts are admin-issued —
          see Pins &amp; OTP.
        </p>
      </div>
    </div>
  );
}
