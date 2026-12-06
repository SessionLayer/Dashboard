import { screen, within } from '@testing-library/react';
import { http } from 'msw';
import { describe, expect, it } from 'vitest';

import { cp, ok, page, problem } from '../../test/msw';
import { server } from '../../test/server';
import { renderWithProviders } from '../../test/utils';
import type { CaKind, CaPublicKey } from '../../api/types';
import { CasScreen } from './CasScreen';

const OPENSSH_LINE =
  'ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTYAAABBBPYAI1wbmxuq1aw5Jd40HXdnYEfDG+jK7cEanzalp7OD7PSW6ThuMrwWeekQ+n+JGWujDob+UI1HMhRnTXP2lAg= sessionlayer-session-ca';

const publicKey = (caKind: CaKind): CaPublicKey => ({
  caKind,
  algorithm: 'ecdsa-p256',
  rotationState: 'active',
  publicKeySpkiDer: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE',
  opensshPublicKey: `${OPENSSH_LINE}-${caKind}`,
  fingerprint: `SHA256:fingerprint-of-the-${caKind}-ca`,
  trusted: [
    {
      rotationState: 'incoming',
      algorithm: 'ecdsa-p256',
      publicKeySpkiDer: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAF',
      opensshPublicKey: `${OPENSSH_LINE}-${caKind}-next`,
      fingerprint: `SHA256:fingerprint-of-the-next-${caKind}-ca`,
    },
    {
      rotationState: 'active',
      algorithm: 'ecdsa-p256',
      publicKeySpkiDer: 'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE',
      opensshPublicKey: `${OPENSSH_LINE}-${caKind}`,
      fingerprint: `SHA256:fingerprint-of-the-${caKind}-ca`,
    },
  ],
});

function serveCas(): void {
  server.use(
    http.get(cp('/v1/cas'), () => page([])),
    http.get(cp('/v1/cas/session/public-key'), () => ok(publicKey('session'))),
    http.get(cp('/v1/cas/user/public-key'), () => ok(publicKey('user'))),
    http.get(cp('/v1/cas/host/public-key'), () => ok(publicKey('host'))),
  );
}

describe('CaPublicKeyPanel', () => {
  it('exports the three SSH CA public keys with copy affordances', async () => {
    serveCas();
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: ['node:enroll'],
    });

    expect(
      (await screen.findAllByText('SHA256:fingerprint-of-the-session-ca'))[0],
    ).toBeInTheDocument();
    expect(
      screen.getAllByText('SHA256:fingerprint-of-the-user-ca')[0],
    ).toBeInTheDocument();
    expect(
      screen.getAllByText('SHA256:fingerprint-of-the-host-ca')[0],
    ).toBeInTheDocument();

    expect(
      screen.getByLabelText('session CA OpenSSH public key'),
    ).toHaveTextContent(`${OPENSSH_LINE}-session`);
    expect(
      screen.getAllByRole('button', { name: 'Copy OpenSSH line' }),
    ).toHaveLength(3);
    expect(
      screen.getAllByRole('button', { name: 'Copy fingerprint' }),
    ).toHaveLength(3);
  });

  it('lists every key each kind trusts, incoming first, for the trust files', async () => {
    serveCas();
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: ['node:enroll'],
    });
    const trusted = await screen.findByRole('list', {
      name: 'session CA trusted keys',
    });
    const items = within(trusted).getAllByRole('listitem');
    expect(items.map((i) => i.textContent)).toEqual([
      'incomingSHA256:fingerprint-of-the-next-session-ca',
      'activeSHA256:fingerprint-of-the-session-ca',
    ]);
    expect(
      screen.getAllByRole('button', { name: 'Copy every trusted line' }),
    ).toHaveLength(3);
  });

  it('does not offer the internal mTLS CA here', async () => {
    serveCas();
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: ['node:enroll'],
    });
    await screen.findAllByText('SHA256:fingerprint-of-the-session-ca');
    expect(screen.queryByText(/mtls CA/i)).not.toBeInTheDocument();
  });

  it('hides the export from a caller without node:enroll', async () => {
    server.use(http.get(cp('/v1/cas'), () => page([])));
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: ['ca:manage'],
    });
    await screen.findByText('No certificate authorities yet');
    expect(screen.queryByText('CA public keys')).not.toBeInTheDocument();
  });

  it('reports a missing kind inline and still exports the others', async () => {
    server.use(
      http.get(cp('/v1/cas'), () => page([])),
      http.get(cp('/v1/cas/session/public-key'), () =>
        ok(publicKey('session')),
      ),
      http.get(cp('/v1/cas/user/public-key'), () => ok(publicKey('user'))),
      http.get(cp('/v1/cas/host/public-key'), () =>
        problem(404, 'No host CA', 'No active host CA exists.'),
      ),
    );
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: ['node:enroll'],
    });

    expect(
      (await screen.findAllByText('SHA256:fingerprint-of-the-session-ca'))[0],
    ).toBeInTheDocument();
    expect(await screen.findByText('No host CA')).toBeInTheDocument();
  });
});
