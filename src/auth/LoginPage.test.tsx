import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';

import { testOidcConfig } from '../test/utils';
import { AuthProvider } from './AuthContext';
import type { OidcConfig } from './config';
import { LoginPage } from './LoginPage';

const unconfigured: OidcConfig = {
  ...testOidcConfig,
  issuer: '',
  authorizeEndpoint: '',
  tokenEndpoint: '',
};

describe('LoginPage', () => {
  it('names the container variables when OIDC is not configured', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <AuthProvider config={unconfigured} redirect={() => undefined}>
          <LoginPage />
        </AuthProvider>
      </QueryClientProvider>,
    );
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('SL_OIDC_ISSUER');
    expect(alert).toHaveTextContent('SL_OIDC_CLIENT_ID');
    // VITE_ values are read at build time and refused by the container.
    expect(alert).not.toHaveTextContent('VITE_');
    expect(alert).not.toHaveTextContent(/build time/i);
  });
});
