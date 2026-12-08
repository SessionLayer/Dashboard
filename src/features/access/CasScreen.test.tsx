import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { server } from '../../test/server';
import { renderWithProviders } from '../../test/utils';
import { cp, page, problem } from '../../test/msw';
import type { CaResource } from '../../api/types';
import { CasScreen } from './CasScreen';

const ca = (over: Partial<CaResource> = {}): CaResource => ({
  id: '44444444-4444-4444-4444-444444444444',
  name: 'user-ca',
  caKind: 'user',
  // What cold start provisions, and the only backend whose key reference carries
  // no rule - so a test about something other than key references is not
  // silently also a test of one.
  backend: 'local',
  keyReference: 'local-user-ca',
  algorithm: 'ecdsa-p256',
  rotationState: 'active',
  origin: 'default',
  version: 7,
  ...over,
});

const MANAGE = ['ca:manage', 'ca:rotate'] as const;

// The shape of an external CA's key line; not a key anyone holds.
const EXTERNAL_KEY =
  'ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTY=';

describe('CasScreen', () => {
  it('renders a page of CAs', async () => {
    server.use(http.get(cp('/v1/cas'), () => page([ca()])));
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    expect(await screen.findByText('user-ca')).toBeInTheDocument();
  });

  it('shows an empty state', async () => {
    server.use(http.get(cp('/v1/cas'), () => page([])));
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    expect(
      await screen.findByText('No certificate authorities yet'),
    ).toBeInTheDocument();
  });

  it('surfaces an RFC 9457 problem', async () => {
    server.use(http.get(cp('/v1/cas'), () => problem(500, 'CA down')));
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    expect(await screen.findByText('CA down')).toBeInTheDocument();
  });

  it('renders a 403 gracefully', async () => {
    server.use(http.get(cp('/v1/cas'), () => problem(403, 'no')));
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: ['audit:read'],
    });
    expect(await screen.findByText('Not permitted')).toBeInTheDocument();
  });

  it('hides create/rotate without their permissions', async () => {
    server.use(http.get(cp('/v1/cas'), () => page([ca()])));
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: ['audit:read'],
    });
    await screen.findByText('user-ca');
    expect(
      screen.queryByRole('button', { name: 'New CA…' }),
    ).not.toBeInTheDocument();
  });

  it('offers every algorithm the contract admits', async () => {
    server.use(http.get(cp('/v1/cas'), () => page([ca()])));
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    expect(await screen.findByText('ecdsa-p256')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'New CA…' }));
    const options = Array.from(
      screen
        .getByRole('combobox', { name: /^Algorithm/ })
        .querySelectorAll('option'),
    ).map((o) => o.value);
    expect(options).toEqual(['ecdsa-p256', 'ecdsa-p384', 'ecdsa-p521']);
  });

  it('lists the four signing backends, and external for the user CA only', async () => {
    server.use(http.get(cp('/v1/cas'), () => page([ca()])));
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    await screen.findByText('user-ca');
    fireEvent.click(screen.getByRole('button', { name: 'New CA…' }));
    const backendLabels = () =>
      Array.from(
        screen
          .getByRole('combobox', { name: 'Backend' })
          .querySelectorAll('option'),
      ).map((o) => o.textContent);
    expect(backendLabels()).toEqual([
      'local',
      'aws_kms',
      'azure_keyvault',
      'vault',
      'external',
    ]);

    fireEvent.change(screen.getByRole('combobox', { name: 'Backend' }), {
      target: { value: 'external' },
    });
    fireEvent.change(screen.getByRole('combobox', { name: 'CA kind' }), {
      target: { value: 'session' },
    });
    expect(backendLabels()).toEqual([
      'local',
      'aws_kms',
      'azure_keyvault',
      'vault',
    ]);
    expect(
      (screen.getByRole('combobox', { name: 'Backend' }) as HTMLSelectElement)
        .value,
    ).toBe('local');
  });

  it('creates a CA and never offers a private-key field', async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.get(cp('/v1/cas'), () => page([ca()])),
      http.post(cp('/v1/cas'), async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(ca({ name: 'host-ca' }), { status: 201 });
      }),
    );
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    await screen.findByText('user-ca');
    fireEvent.click(screen.getByRole('button', { name: 'New CA…' }));
    fireEvent.change(screen.getByRole('textbox', { name: 'Name' }), {
      target: { value: 'host-ca' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: 'Key reference' }), {
      target: { value: 'arn:aws:kms:key/xyz' },
    });
    expect(screen.queryByLabelText(/private key/i)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Create CA' }));
    await waitFor(() => {
      expect(body?.name).toBe('host-ca');
    });
    expect(body?.keyReference).toBe('arn:aws:kms:key/xyz');
    expect(body).not.toHaveProperty('privateKey');
  });

  it('sends the version on edit', async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.get(cp('/v1/cas'), () =>
        page([ca({ version: 7, rotationState: 'expired' })]),
      ),
      http.put(cp('/v1/cas/:caId'), async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(ca({ version: 8 }));
      }),
    );
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    fireEvent.click(await screen.findByText('user-ca'));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Save changes' }),
    );
    await waitFor(() => {
      expect(body?.version).toBe(7);
    });
  });

  it('surfaces a 409 stale-version conflict with a reload hint', async () => {
    server.use(
      http.get(cp('/v1/cas'), () =>
        page([ca({ version: 7, rotationState: 'expired' })]),
      ),
      http.put(cp('/v1/cas/:caId'), () => problem(409, 'Version conflict')),
    );
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    fireEvent.click(await screen.findByText('user-ca'));
    fireEvent.click(await screen.findByRole('button', { name: 'Edit' }));
    fireEvent.click(
      await screen.findByRole('button', { name: 'Save changes' }),
    );

    expect(await screen.findByText('Version conflict')).toBeInTheDocument();
    expect(
      screen.getByText(/changed since you loaded it/i),
    ).toBeInTheDocument();
  });

  it.each([
    ['incoming', /abandon it/],
    ['active', /always keeps a signer/],
    ['outgoing', /Drain it/],
  ] as const)(
    'offers neither Edit nor Delete on an %s CA, and says why',
    async (rotationState, why) => {
      server.use(http.get(cp('/v1/cas'), () => page([ca({ rotationState })])));
      renderWithProviders(<CasScreen />, {
        authenticated: true,
        permissions: [...MANAGE],
      });
      fireEvent.click(await screen.findByText('user-ca'));
      const dialog = await screen.findByRole('dialog');
      expect(within(dialog).getByText(why)).toBeInTheDocument();
      expect(
        within(dialog).queryByRole('button', { name: 'Edit' }),
      ).not.toBeInTheDocument();
      expect(
        within(dialog).queryByRole('button', { name: 'Delete' }),
      ).not.toBeInTheDocument();
      expect(
        within(dialog).getByRole('button', { name: 'Rotate' }),
      ).toBeEnabled();
    },
  );

  it('offers Edit and Delete on an expired CA', async () => {
    server.use(
      http.get(cp('/v1/cas'), () => page([ca({ rotationState: 'expired' })])),
    );
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    fireEvent.click(await screen.findByText('user-ca'));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Edit' })).toBeEnabled();
    expect(
      within(dialog).getByRole('button', { name: 'Delete' }),
    ).toBeEnabled();
    expect(within(dialog).queryByText(/trusted set/)).not.toBeInTheDocument();
  });

  it('rotates a CA after confirmation via the inline row action', async () => {
    let rotated = false;
    server.use(
      http.get(cp('/v1/cas'), () => page([ca()])),
      http.post(cp('/v1/cas/:caId/rotate'), () => {
        rotated = true;
        return HttpResponse.json(ca());
      }),
    );
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    await screen.findByText('user-ca');
    fireEvent.click(screen.getByRole('button', { name: 'Rotate' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rotate' }));
    await waitFor(() => {
      expect(rotated).toBe(true);
    });
  });

  it('rotates a CA from the detail dialog too', async () => {
    let rotated = false;
    server.use(
      http.get(cp('/v1/cas'), () => page([ca()])),
      http.post(cp('/v1/cas/:caId/rotate'), () => {
        rotated = true;
        return HttpResponse.json(ca());
      }),
    );
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    fireEvent.click(await screen.findByText('user-ca'));
    const detail = screen.getByRole('dialog');
    fireEvent.click(within(detail).getByRole('button', { name: 'Rotate' }));
    const confirm = screen.getByRole('dialog');
    fireEvent.click(within(confirm).getByRole('button', { name: 'Rotate' }));
    await waitFor(() => {
      expect(rotated).toBe(true);
    });
  });

  it('hides the inline Rotate action without ca:rotate', async () => {
    server.use(http.get(cp('/v1/cas'), () => page([ca()])));
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: ['ca:manage'],
    });
    await screen.findByText('user-ca');
    expect(
      screen.queryByRole('button', { name: 'Rotate' }),
    ).not.toBeInTheDocument();
  });

  it('rotates onto a different backend via the override field', async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.get(cp('/v1/cas'), () => page([ca()])),
      http.post(cp('/v1/cas/:caId/rotate'), async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(ca());
      }),
    );
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    await screen.findByText('user-ca');
    fireEvent.click(screen.getByRole('button', { name: 'Rotate' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(
      within(dialog).getByRole('combobox', { name: 'Backend' }),
      { target: { value: 'azure_keyvault' } },
    );
    fireEvent.change(
      within(dialog).getByRole('textbox', {
        name: 'Incoming key reference',
      }),
      {
        target: {
          value:
            'https://example.vault.azure.net/keys/session-ca/abcd1234abcd1234abcd1234abcd1234',
        },
      },
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rotate' }));
    await waitFor(() => {
      expect(body?.backend).toBe('azure_keyvault');
    });
    expect(body?.keyReference).toBe(
      'https://example.vault.azure.net/keys/session-ca/abcd1234abcd1234abcd1234abcd1234',
    );
  });

  it('blocks rotating onto azure_keyvault without a versioned key reference', async () => {
    server.use(http.get(cp('/v1/cas'), () => page([ca()])));
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    await screen.findByText('user-ca');
    fireEvent.click(screen.getByRole('button', { name: 'Rotate' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(
      within(dialog).getByRole('combobox', { name: 'Backend' }),
      { target: { value: 'azure_keyvault' } },
    );
    const rotateButton = within(dialog).getByRole('button', {
      name: 'Rotate',
    });
    expect(rotateButton).toBeDisabled();

    fireEvent.change(
      within(dialog).getByRole('textbox', {
        name: 'Incoming key reference',
      }),
      { target: { value: 'not-a-key-vault-reference' } },
    );
    expect(rotateButton).toBeDisabled();
    expect(
      within(dialog).getByText(/versioned Key Vault key identifier/),
    ).toBeInTheDocument();
  });

  it('rotates onto aws_kms with a key ARN', async () => {
    let body: Record<string, unknown> | undefined;
    const arn =
      'arn:aws:kms:us-east-1:123456789012:key/' +
      '5831a034-6a75-444e-8fd4-f1b57f27b4b9';
    server.use(
      http.get(cp('/v1/cas'), () => page([ca()])),
      http.post(cp('/v1/cas/:caId/rotate'), async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(ca());
      }),
    );
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    await screen.findByText('user-ca');
    fireEvent.click(screen.getByRole('button', { name: 'Rotate' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(
      within(dialog).getByRole('combobox', { name: 'Backend' }),
      { target: { value: 'aws_kms' } },
    );
    fireEvent.change(
      within(dialog).getByRole('textbox', {
        name: 'Incoming key reference',
      }),
      { target: { value: arn } },
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rotate' }));
    await waitFor(() => {
      expect(body?.backend).toBe('aws_kms');
    });
    expect(body?.keyReference).toBe(arn);
  });

  it.each([
    ['ssh-session/roles/session', true],
    ['teams/a.b/ssh@x/roles/session_ca', true],
    ['', false],
    ['ssh-session/session', false],
    ['/roles/session', false],
    ['ssh-session/roles/', false],
    ['ssh-session/roles/a/b', false],
    ['../roles/session', false],
    ['ssh-session//roles/session', false],
  ] as const)(
    'accepts %j as a vault role path: %s',
    async (reference, accepted) => {
      server.use(http.get(cp('/v1/cas'), () => page([ca()])));
      renderWithProviders(<CasScreen />, {
        authenticated: true,
        permissions: [...MANAGE],
      });
      await screen.findByText('user-ca');
      fireEvent.click(screen.getByRole('button', { name: 'Rotate' }));
      const dialog = screen.getByRole('dialog');
      fireEvent.change(
        within(dialog).getByRole('combobox', { name: 'Backend' }),
        { target: { value: 'vault' } },
      );
      fireEvent.change(
        within(dialog).getByRole('textbox', {
          name: 'Incoming key reference',
        }),
        { target: { value: reference } },
      );
      const rotateButton = within(dialog).getByRole('button', {
        name: 'Rotate',
      });
      if (accepted) {
        expect(rotateButton).toBeEnabled();
      } else {
        expect(rotateButton).toBeDisabled();
      }
    },
  );

  it('rotates onto vault with an SSH engine role path', async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.get(cp('/v1/cas'), () => page([ca()])),
      http.post(cp('/v1/cas/:caId/rotate'), async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(ca());
      }),
    );
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    await screen.findByText('user-ca');
    fireEvent.click(screen.getByRole('button', { name: 'Rotate' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(
      within(dialog).getByRole('combobox', { name: 'Backend' }),
      { target: { value: 'vault' } },
    );
    fireEvent.change(
      within(dialog).getByRole('textbox', {
        name: 'Incoming key reference',
      }),
      { target: { value: 'ssh-session/roles/session' } },
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rotate' }));
    await waitFor(() => {
      expect(body?.backend).toBe('vault');
    });
    expect(body?.keyReference).toBe('ssh-session/roles/session');
  });

  it('offers external when rotating the user CA, and never another kind', async () => {
    server.use(
      http.get(cp('/v1/cas'), () =>
        page([
          ca(),
          ca({
            id: '55555555-5555-5555-5555-555555555555',
            name: 'session-ca',
            caKind: 'session',
          }),
        ]),
      ),
    );
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    await screen.findByText('session-ca');
    const rotateOptions = (rowName: string) => {
      const row = screen.getByText(rowName).closest('tr');
      if (row === null) throw new Error(`no row for ${rowName}`);
      fireEvent.click(within(row).getByRole('button', { name: 'Rotate' }));
      const dialog = screen.getByRole('dialog');
      const values = Array.from(
        within(dialog)
          .getByRole('combobox', { name: 'Backend' })
          .querySelectorAll('option'),
      ).map((o) => o.value);
      fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
      return values;
    };

    expect(rotateOptions('user-ca')).toContain('external');
    expect(rotateOptions('session-ca')).not.toContain('external');
  });

  it('rotates the user CA onto an external CA with its ECDSA key line', async () => {
    let body: Record<string, unknown> | undefined;
    server.use(
      http.get(cp('/v1/cas'), () => page([ca()])),
      http.post(cp('/v1/cas/:caId/rotate'), async ({ request }) => {
        body = (await request.json()) as Record<string, unknown>;
        return HttpResponse.json(ca());
      }),
    );
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    await screen.findByText('user-ca');
    fireEvent.click(screen.getByRole('button', { name: 'Rotate' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(
      within(dialog).getByRole('combobox', { name: 'Backend' }),
      { target: { value: 'external' } },
    );
    const rotateButton = within(dialog).getByRole('button', {
      name: 'Rotate',
    });
    expect(rotateButton).toBeDisabled();
    fireEvent.change(
      within(dialog).getByRole('textbox', {
        name: 'Incoming key reference',
      }),
      { target: { value: `${EXTERNAL_KEY} step-ca user CA` } },
    );
    expect(rotateButton).toBeEnabled();
    fireEvent.click(rotateButton);
    await waitFor(() => {
      expect(body?.backend).toBe('external');
    });
    expect(body?.keyReference).toBe(`${EXTERNAL_KEY} step-ca user CA`);
    // The Control Plane takes the key's own curve when none is named.
    expect(body?.algorithm).toBeUndefined();
  });

  it.each([
    ['ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIExample', /must be ECDSA/],
    ['ssh-rsa AAAAB3NzaC1yc2EAAAADAQABAAABAQExample', /must be ECDSA/],
    ['cert-authority ecdsa-sha2-nistp256 AAAAE2Vj', /one OpenSSH line/],
    ['-----BEGIN PUBLIC KEY-----', /one OpenSSH line/],
    ['ecdsa-sha2-nistp256', /one OpenSSH line/],
  ])('refuses %s as an external CA key', async (key, message) => {
    server.use(http.get(cp('/v1/cas'), () => page([ca()])));
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    await screen.findByText('user-ca');
    fireEvent.click(screen.getByRole('button', { name: 'Rotate' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(
      within(dialog).getByRole('combobox', { name: 'Backend' }),
      { target: { value: 'external' } },
    );
    fireEvent.change(
      within(dialog).getByRole('textbox', {
        name: 'Incoming key reference',
      }),
      { target: { value: key } },
    );
    expect(within(dialog).getByText(message)).toBeInTheDocument();
    expect(
      within(dialog).getByRole('button', { name: 'Rotate' }),
    ).toBeDisabled();
  });

  it('shows the 409 detail when the Control Plane refuses an external CA', async () => {
    const detail =
      'a user CA on the external backend needs sessionlayer.ca.external.user-cert.key-id-pattern: the key id of a certificate the external CA issued is mapped to an identity through it, never taken verbatim';
    server.use(
      http.get(cp('/v1/cas'), () => page([ca()])),
      http.post(cp('/v1/cas/:caId/rotate'), () =>
        problem(409, 'Conflict', detail),
      ),
    );
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    await screen.findByText('user-ca');
    fireEvent.click(screen.getByRole('button', { name: 'Rotate' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(
      within(dialog).getByRole('combobox', { name: 'Backend' }),
      { target: { value: 'external' } },
    );
    fireEvent.change(
      within(dialog).getByRole('textbox', {
        name: 'Incoming key reference',
      }),
      { target: { value: EXTERNAL_KEY } },
    );
    fireEvent.click(within(dialog).getByRole('button', { name: 'Rotate' }));
    expect(await within(dialog).findByText(detail)).toBeInTheDocument();
  });

  it('labels an external CA key as its public key', async () => {
    server.use(
      http.get(cp('/v1/cas'), () =>
        page([ca({ backend: 'external', keyReference: EXTERNAL_KEY })]),
      ),
    );
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    fireEvent.click(await screen.findByText('user-ca'));
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText('Public key')).toBeInTheDocument();
    expect(within(dialog).getByText(EXTERNAL_KEY)).toBeInTheDocument();
  });

  it('refuses a KMS alias ARN by name, not as a generic shape error', async () => {
    server.use(http.get(cp('/v1/cas'), () => page([ca()])));
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    await screen.findByText('user-ca');
    fireEvent.click(screen.getByRole('button', { name: 'Rotate' }));
    const dialog = screen.getByRole('dialog');
    fireEvent.change(
      within(dialog).getByRole('combobox', { name: 'Backend' }),
      { target: { value: 'aws_kms' } },
    );
    const rotateButton = within(dialog).getByRole('button', {
      name: 'Rotate',
    });
    expect(rotateButton).toBeDisabled();

    fireEvent.change(
      within(dialog).getByRole('textbox', {
        name: 'Incoming key reference',
      }),
      {
        target: {
          value: 'arn:aws:kms:us-east-1:123456789012:alias/session-ca',
        },
      },
    );
    expect(rotateButton).toBeDisabled();
    expect(
      within(dialog).getByText(/alias ARN is refused/),
    ).toBeInTheDocument();
  });

  it('deletes an expired CA after confirmation', async () => {
    let deleted = false;
    server.use(
      http.get(cp('/v1/cas'), () => page([ca({ rotationState: 'expired' })])),
      http.delete(cp('/v1/cas/:caId'), () => {
        deleted = true;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderWithProviders(<CasScreen />, {
      authenticated: true,
      permissions: [...MANAGE],
    });
    fireEvent.click(await screen.findByText('user-ca'));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      expect(deleted).toBe(true);
    });
  });
});
