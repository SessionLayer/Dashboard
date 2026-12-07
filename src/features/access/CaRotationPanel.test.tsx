import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { http, HttpResponse } from 'msw';
import { describe, expect, it } from 'vitest';

import { server } from '../../test/server';
import { renderWithProviders } from '../../test/utils';
import { cp, page, problem } from '../../test/msw';
import type { CaResource } from '../../api/types';
import { CaRotationPanel } from './CaRotationPanel';
import { formatTrustedFor, trustedMinutes } from './caRotation';

const minutesAgo = (minutes: number): string =>
  new Date(Date.now() - minutes * 60_000).toISOString();

const ca = (over: Partial<CaResource>): CaResource => ({
  id: '00000000-0000-0000-0000-000000000000',
  name: 'ca',
  caKind: 'session',
  backend: 'local',
  keyReference: 'local',
  algorithm: 'ecdsa-p256',
  rotationState: 'active',
  origin: 'default',
  version: 1,
  ...over,
});

const INCOMING = ca({
  id: '11111111-1111-1111-1111-111111111111',
  name: 'session-ca-next',
  rotationState: 'incoming',
  trustedSince: minutesAgo(45),
});
const ACTIVE = ca({
  id: '22222222-2222-2222-2222-222222222222',
  name: 'session-ca',
  rotationState: 'active',
  trustedSince: minutesAgo(60 * 24 * 30),
});
const OUTGOING = ca({
  id: '33333333-3333-3333-3333-333333333333',
  name: 'session-ca-old',
  rotationState: 'outgoing',
  trustedSince: minutesAgo(60 * 24 * 90),
});
const EXPIRED = ca({
  id: '44444444-4444-4444-4444-444444444444',
  name: 'session-ca-older',
  rotationState: 'expired',
});
const USER_ACTIVE = ca({
  id: '55555555-5555-5555-5555-555555555555',
  name: 'user-ca',
  caKind: 'user',
  trustedSince: minutesAgo(5),
});

const ROTATE = ['ca:manage', 'ca:rotate'] as const;

function serve(items: CaResource[]): void {
  server.use(http.get(cp('/v1/cas'), () => page(items)));
}

function rowOf(kind: string, state: string): HTMLElement {
  const table = screen.getByRole('table', { name: `${kind} CA trusted set` });
  const row = within(table)
    .getAllByRole('row')
    .find((r) => within(r).queryByText(state) !== null);
  if (row === undefined) throw new Error(`no ${state} row for ${kind}`);
  return row;
}

describe('trusted-for formatting', () => {
  it('counts whole minutes since trustedSince', () => {
    const now = Date.parse('2026-12-07T12:00:00Z');
    expect(trustedMinutes('2026-12-07T11:14:30Z', now)).toBe(45);
    expect(trustedMinutes(undefined, now)).toBeUndefined();
    expect(trustedMinutes('not a date', now)).toBeUndefined();
    expect(trustedMinutes('2026-12-07T12:05:00Z', now)).toBe(0);
  });

  it('formats minutes, hours and days', () => {
    expect(formatTrustedFor(45)).toBe('45 min');
    expect(formatTrustedFor(185)).toBe('3 h 5 min');
    expect(formatTrustedFor(60 * 52)).toBe('2 d 4 h');
    expect(formatTrustedFor(undefined)).toBe('unknown');
  });
});

describe('CaRotationPanel', () => {
  it("shows each kind's trusted set in rotation order, without expired CAs", async () => {
    serve([OUTGOING, EXPIRED, ACTIVE, INCOMING, USER_ACTIVE]);
    renderWithProviders(<CaRotationPanel />, {
      authenticated: true,
      permissions: [...ROTATE],
    });
    const table = await screen.findByRole('table', {
      name: 'session CA trusted set',
    });
    const states = within(table)
      .getAllByRole('row')
      .slice(1)
      .map((r) => within(r).getAllByRole('cell')[0]?.textContent);
    expect(states).toEqual(['incoming', 'active', 'outgoing']);
    expect(
      within(rowOf('session', 'incoming')).getByText('45 min'),
    ).toBeInTheDocument();
    expect(
      within(rowOf('user', 'active')).getByText('5 min'),
    ).toBeInTheDocument();
    expect(screen.getByText('No trusted host CA.')).toBeInTheDocument();
  });

  it('renders nothing while the list has nothing to show', async () => {
    server.use(http.get(cp('/v1/cas'), () => problem(500, 'CA down')));
    const { container } = renderWithProviders(<CaRotationPanel />, {
      authenticated: true,
      permissions: [...ROTATE],
    });
    await waitFor(() => {
      expect(container).toBeEmptyDOMElement();
    });
  });

  it('offers promote and abandon on the incoming CA and drain on the outgoing one', async () => {
    serve([INCOMING, ACTIVE, OUTGOING]);
    renderWithProviders(<CaRotationPanel />, {
      authenticated: true,
      permissions: [...ROTATE],
    });
    await screen.findByRole('table', { name: 'session CA trusted set' });
    const incoming = rowOf('session', 'incoming');
    expect(
      within(incoming).getByRole('button', { name: 'Promote' }),
    ).toBeInTheDocument();
    expect(
      within(incoming).getByRole('button', { name: 'Abandon' }),
    ).toBeInTheDocument();
    expect(
      within(rowOf('session', 'outgoing')).getByRole('button', {
        name: 'Drain',
      }),
    ).toBeInTheDocument();
    expect(
      within(rowOf('session', 'active')).queryAllByRole('button'),
    ).toHaveLength(0);
  });

  it.each([
    [['ca:rotate'], true],
    [['ca:manage'], false],
  ] as const)(
    'gates Abandon on ca:rotate, the permission that began the rotation (%j)',
    async (permissions, shown) => {
      serve([INCOMING, ACTIVE]);
      renderWithProviders(<CaRotationPanel />, {
        authenticated: true,
        permissions: [...permissions],
      });
      await screen.findByRole('table', { name: 'session CA trusted set' });
      expect(
        within(rowOf('session', 'incoming')).queryByRole('button', {
          name: 'Abandon',
        }) !== null,
      ).toBe(shown);
    },
  );

  it('hides the actions without their permissions', async () => {
    serve([INCOMING, ACTIVE, OUTGOING]);
    renderWithProviders(<CaRotationPanel />, {
      authenticated: true,
      permissions: ['audit:read'],
    });
    await screen.findByRole('table', { name: 'session CA trusted set' });
    expect(
      screen.queryByRole('button', { name: 'Promote' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Abandon' }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Drain' }),
    ).not.toBeInTheDocument();
  });

  it('warns how long the incoming key has been trusted, then promotes it', async () => {
    let promoted: string | undefined;
    serve([INCOMING, ACTIVE]);
    server.use(
      http.post(cp('/v1/cas/:caId/promote'), ({ params }) => {
        promoted = params.caId as string;
        return HttpResponse.json({ ...INCOMING, rotationState: 'active' });
      }),
    );
    renderWithProviders(<CaRotationPanel />, {
      authenticated: true,
      permissions: [...ROTATE],
    });
    await screen.findByRole('table', { name: 'session CA trusted set' });
    fireEvent.click(
      within(rowOf('session', 'incoming')).getByRole('button', {
        name: 'Promote',
      }),
    );

    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByText(/trusted for 45 min/)).toBeInTheDocument();
    expect(
      within(dialog).getByText(/every node's TrustedUserCAKeys/),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Promote' }));
    await waitFor(() => {
      expect(promoted).toBe(INCOMING.id);
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('names the ProxyJump clients when promoting a host CA', async () => {
    serve([
      ca({
        id: INCOMING.id,
        name: 'host-ca-next',
        caKind: 'host',
        rotationState: 'incoming',
        trustedSince: minutesAgo(10),
      }),
      ca({ caKind: 'host' }),
    ]);
    renderWithProviders(<CaRotationPanel />, {
      authenticated: true,
      permissions: [...ROTATE],
    });
    await screen.findByRole('table', { name: 'host CA trusted set' });
    fireEvent.click(
      within(rowOf('host', 'incoming')).getByRole('button', {
        name: 'Promote',
      }),
    );
    expect(
      within(screen.getByRole('dialog')).getByText(
        /every ProxyJump client's @cert-authority line/,
      ),
    ).toBeInTheDocument();
  });

  it('shows when a refused drain is allowed and forces it only after the CA name is typed', async () => {
    const bodies: unknown[] = [];
    const drainableAt = new Date(Date.now() + 3 * 3_600_000).toISOString();
    serve([ACTIVE, OUTGOING]);
    server.use(
      http.post(cp('/v1/cas/:caId/drain'), async ({ request }) => {
        const body = (await request.json()) as { force?: boolean };
        bodies.push(body);
        return body.force === true
          ? HttpResponse.json({ ...OUTGOING, rotationState: 'expired' })
          : problem(
              409,
              'Conflict',
              `the outgoing 'session' CA ${OUTGOING.id} can be drained from ${drainableAt}.`,
              { drainableAt },
            );
      }),
    );
    renderWithProviders(<CaRotationPanel />, {
      authenticated: true,
      permissions: [...ROTATE],
    });
    await screen.findByRole('table', { name: 'session CA trusted set' });
    fireEvent.click(
      within(rowOf('session', 'outgoing')).getByRole('button', {
        name: 'Drain',
      }),
    );

    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Drain' }));
    const refusal = await within(dialog).findByRole('alert');
    expect(refusal).toHaveTextContent(/^Not yet: it can be drained in 3 hours/);
    expect(refusal.querySelector('time')).toHaveAttribute(
      'datetime',
      drainableAt,
    );

    const force = within(dialog).getByRole('button', { name: 'Force drain' });
    expect(force).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('CA name'), {
      target: { value: 'session-ca' },
    });
    expect(force).toBeDisabled();
    fireEvent.change(within(dialog).getByLabelText('CA name'), {
      target: { value: OUTGOING.name },
    });
    expect(force).toBeEnabled();
    fireEvent.click(force);

    await waitFor(() => {
      expect(bodies).toEqual([{ force: false }, { force: true }]);
    });
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
  });

  it('shows a conflict without drainableAt as a problem, without offering force', async () => {
    serve([ACTIVE, OUTGOING]);
    server.use(
      http.post(cp('/v1/cas/:caId/drain'), () =>
        problem(409, 'Conflict', 'the CA is not outgoing'),
      ),
    );
    renderWithProviders(<CaRotationPanel />, {
      authenticated: true,
      permissions: [...ROTATE],
    });
    await screen.findByRole('table', { name: 'session CA trusted set' });
    fireEvent.click(
      within(rowOf('session', 'outgoing')).getByRole('button', {
        name: 'Drain',
      }),
    );
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Drain' }));
    expect(
      await within(dialog).findByText('the CA is not outgoing'),
    ).toBeInTheDocument();
    expect(
      within(dialog).queryByRole('button', { name: 'Force drain' }),
    ).not.toBeInTheDocument();
    expect(within(dialog).queryByLabelText('CA name')).not.toBeInTheDocument();
  });

  it('shows a drain failure other than a conflict without offering force', async () => {
    serve([ACTIVE, OUTGOING]);
    server.use(
      http.post(cp('/v1/cas/:caId/drain'), () =>
        problem(403, 'Forbidden', 'not allowed'),
      ),
    );
    renderWithProviders(<CaRotationPanel />, {
      authenticated: true,
      permissions: [...ROTATE],
    });
    await screen.findByRole('table', { name: 'session CA trusted set' });
    fireEvent.click(
      within(rowOf('session', 'outgoing')).getByRole('button', {
        name: 'Drain',
      }),
    );
    const dialog = screen.getByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Drain' }));
    expect(await within(dialog).findByRole('alert')).toBeInTheDocument();
    expect(
      within(dialog).queryByRole('button', { name: 'Force drain' }),
    ).not.toBeInTheDocument();
  });

  it('abandons a pending incoming CA with a DELETE', async () => {
    let deleted: string | undefined;
    serve([INCOMING, ACTIVE]);
    server.use(
      http.delete(cp('/v1/cas/:caId'), ({ params }) => {
        deleted = params.caId as string;
        return new HttpResponse(null, { status: 204 });
      }),
    );
    renderWithProviders(<CaRotationPanel />, {
      authenticated: true,
      permissions: [...ROTATE],
    });
    await screen.findByRole('table', { name: 'session CA trusted set' });
    fireEvent.click(
      within(rowOf('session', 'incoming')).getByRole('button', {
        name: 'Abandon',
      }),
    );
    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByText(/before it ever signs/),
    ).toBeInTheDocument();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Abandon' }));
    await waitFor(() => {
      expect(deleted).toBe(INCOMING.id);
    });
  });
});
