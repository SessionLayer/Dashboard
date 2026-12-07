import { useState } from 'react';

import {
  Badge,
  Button,
  ConfirmDialog,
  DataTable,
  Dialog,
  ProblemAlert,
  TextField,
  Time,
  enumMembers,
  type BadgeTone,
  type Column,
} from '../../ui';
import { useCan } from '../../auth/AuthContext';
import { ProblemError } from '../../api/problem';
import type { CaKind, CaResource, CaRotationState } from '../../api/types';
import { formatTrustedFor, trustedMinutes } from './caRotation';
import { useCas, useDeleteCa, useDrainCa, usePromoteCa } from './hooks';

const SSH_KINDS = enumMembers<CaKind>({
  session: true,
  user: true,
  host: true,
});

/** The trusted set, in the order a rotation moves through it. */
const TRUSTED_ORDER: CaRotationState[] = ['incoming', 'active', 'outgoing'];

const ROTATION_TONE: Record<CaRotationState, BadgeTone> = {
  incoming: 'info',
  active: 'pass',
  outgoing: 'warn',
  expired: 'fail',
};

/** Who has to trust a kind's new key before it may sign. */
const TRUSTED_BY: Record<CaKind, string> = {
  session: "every node's TrustedUserCAKeys",
  host: "every ProxyJump client's @cert-authority line",
  user: 'everything that verifies certificates from this CA',
};

type Action =
  | { kind: 'promote'; row: CaResource }
  | { kind: 'drain'; row: CaResource }
  | { kind: 'abandon'; row: CaResource };

/**
 * Staged rotation, per SSH CA kind: rotate stores a new key as `incoming`, the
 * operator distributes the kind's trusted keys, promotes the incoming CA, and
 * later drains the outgoing one. The Control Plane cannot see the fleet's trust
 * files, so every step that depends on them says so.
 */
export function CaRotationPanel() {
  const cas = useCas();
  const canRotate = useCan('ca:rotate');
  const [now] = useState(() => Date.now());
  const [action, setAction] = useState<Action | null>(null);
  const close = () => {
    setAction(null);
  };

  // A kind holds at most one CA per rotation state, so the state names the row;
  // the dialogs name the CA itself.
  const columns: Column<CaResource>[] = [
    {
      header: 'State',
      cell: (r) => (
        <Badge tone={ROTATION_TONE[r.rotationState]}>{r.rotationState}</Badge>
      ),
    },
    {
      header: 'Trusted for',
      cell: (r) => formatTrustedFor(trustedMinutes(r.trustedSince, now)),
    },
    {
      header: 'Actions',
      align: 'right',
      cell: (r) => (
        <span className="cluster">
          {canRotate && r.rotationState === 'incoming' && (
            <Button
              size="sm"
              variant="info"
              onClick={() => {
                setAction({ kind: 'promote', row: r });
              }}
            >
              Promote
            </Button>
          )}
          {canRotate && r.rotationState === 'incoming' && (
            <Button
              size="sm"
              variant="danger"
              onClick={() => {
                setAction({ kind: 'abandon', row: r });
              }}
            >
              Abandon
            </Button>
          )}
          {canRotate && r.rotationState === 'outgoing' && (
            <Button
              size="sm"
              variant="info"
              onClick={() => {
                setAction({ kind: 'drain', row: r });
              }}
            >
              Drain
            </Button>
          )}
        </span>
      ),
    },
  ];

  // The CA list above reports loading, errors and an empty list.
  if (cas.isPending || cas.isError || cas.items.length === 0) return null;

  return (
    <section className="subsection">
      <header className="page-header">
        <div>
          <h2 className="page-title">Rotation</h2>
          <p className="page-description muted">
            Each kind&apos;s trusted set. Rotate stores a new key as incoming;
            distribute the kind&apos;s trusted keys, promote the incoming CA,
            then drain the outgoing one once its certificates have expired.
          </p>
        </div>
      </header>
      {SSH_KINDS.map((kind) => {
        const trusted = cas.items
          .filter(
            (ca) =>
              ca.caKind === kind && TRUSTED_ORDER.includes(ca.rotationState),
          )
          .sort(
            (a, b) =>
              TRUSTED_ORDER.indexOf(a.rotationState) -
              TRUSTED_ORDER.indexOf(b.rotationState),
          );
        return (
          <div className="subsection" key={kind}>
            <h3 className="page-title">{kind} CA</h3>
            {trusted.length === 0 ? (
              <p className="muted">No trusted {kind} CA.</p>
            ) : (
              <DataTable
                columns={columns}
                rows={trusted}
                rowKey={(r) => r.id}
                caption={`${kind} CA trusted set`}
              />
            )}
          </div>
        );
      })}

      {action?.kind === 'promote' && (
        <PromoteCaDialog row={action.row} now={now} onDone={close} />
      )}
      {action?.kind === 'drain' && (
        <DrainCaDialog row={action.row} onDone={close} />
      )}
      {action?.kind === 'abandon' && (
        <AbandonCaDialog row={action.row} onDone={close} />
      )}
    </section>
  );
}

function PromoteCaDialog({
  row,
  now,
  onDone,
}: {
  row: CaResource;
  now: number;
  onDone: () => void;
}) {
  const promote = usePromoteCa();
  const minutes = trustedMinutes(row.trustedSince, now);
  return (
    <ConfirmDialog
      title={`Promote CA "${row.name}"?`}
      confirmLabel="Promote"
      variant="primary"
      pending={promote.isPending}
      error={promote.error}
      onConfirm={() => {
        promote.mutate(row.id, { onSuccess: onDone });
      }}
      onClose={onDone}
    >
      <p role="alert">
        This key has been trusted for {formatTrustedFor(minutes)}. Make sure{' '}
        {TRUSTED_BY[row.caKind]} has it before you promote: from then on it
        signs every {row.caKind} certificate, and anything that does not trust
        it refuses them.
      </p>
      <p>
        The current active CA becomes outgoing and stays trusted until you drain
        it.
      </p>
    </ConfirmDialog>
  );
}

function DrainCaDialog({
  row,
  onDone,
}: {
  row: CaResource;
  onDone: () => void;
}) {
  const drain = useDrainCa();
  const [typed, setTyped] = useState('');
  // Only the refusal of an early drain carries `drainableAt`. Any other 409,
  // such as a CA that is no longer outgoing, is not one force would overcome.
  const drainableAt =
    drain.error instanceof ProblemError && drain.error.isConflict
      ? drain.error.problem?.drainableAt
      : undefined;
  const forcing = drainableAt !== undefined;

  return (
    <Dialog
      title={`Drain CA "${row.name}"?`}
      onClose={onDone}
      footer={
        <>
          <Button variant="ghost" onClick={onDone} disabled={drain.isPending}>
            Cancel
          </Button>
          {forcing ? (
            <Button
              variant="danger"
              disabled={drain.isPending || typed !== row.name}
              onClick={() => {
                drain.mutate(
                  { id: row.id, force: true },
                  { onSuccess: onDone },
                );
              }}
            >
              {drain.isPending ? 'Working…' : 'Force drain'}
            </Button>
          ) : (
            <Button
              variant="primary"
              disabled={drain.isPending}
              onClick={() => {
                drain.mutate(
                  { id: row.id, force: false },
                  { onSuccess: onDone },
                );
              }}
            >
              {drain.isPending ? 'Working…' : 'Drain'}
            </Button>
          )}
        </>
      }
    >
      <p>
        The outgoing key leaves the {row.caKind} CA&apos;s trusted set and the
        public-key export, and certificates it signed stop being accepted.
        Remove its line from your trust files afterwards.
      </p>
      {forcing ? (
        <>
          <p role="alert">
            Not yet: it can be drained <Time value={drainableAt} />, once the
            certificates its key signed have expired.
          </p>
          <p>
            Forcing drains it now, for a key believed compromised: lock the
            affected identities first. Sessions whose certificates it signed are
            refused from then on. Type the CA&apos;s name to force the drain.
          </p>
          <TextField
            label="CA name"
            value={typed}
            onChange={setTyped}
            hint={row.name}
          />
        </>
      ) : (
        drain.error !== null && <ProblemAlert error={drain.error} />
      )}
    </Dialog>
  );
}

function AbandonCaDialog({
  row,
  onDone,
}: {
  row: CaResource;
  onDone: () => void;
}) {
  const del = useDeleteCa();
  return (
    <ConfirmDialog
      title={`Abandon incoming CA "${row.name}"?`}
      confirmLabel="Abandon"
      pending={del.isPending}
      error={del.error}
      onConfirm={() => {
        del.mutate(row.id, { onSuccess: onDone });
      }}
      onClose={onDone}
    >
      <p>
        Deletes the incoming CA and its key before it ever signs. Remove its
        line from any trust file you already added it to.
      </p>
    </ConfirmDialog>
  );
}
