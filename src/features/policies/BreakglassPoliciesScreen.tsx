import { useState } from 'react';

import {
  Dialog,
  ConfirmDialog,
  Button,
  DetailList,
  Detail,
  Time,
  TextField,
  type Column,
} from '../../ui';
import { useCan } from '../../auth/AuthContext';
import type { BreakglassPolicyResource } from '../../api/types';
import { CrudScreen, OriginBadge, FormDialog } from './common';
import {
  useBreakglassPolicies,
  useCreateBreakglassPolicy,
  useDeleteBreakglassPolicy,
} from './hooks';

const PERM = 'breakglass:manage';

// Break-glass behaviour is fixed by the Control Plane, so a policy is only a
// name that activations reference; there is nothing to edit after creation.
const FIXED_BEHAVIOUR =
  'Every break-glass session is recorded in strict mode, raises the breakglass.authenticated audit event and awaits review; both the FIDO2 key and the offline-code paths are always available.';

type View =
  | { kind: 'none' }
  | { kind: 'new' }
  | { kind: 'detail'; row: BreakglassPolicyResource }
  | { kind: 'delete'; row: BreakglassPolicyResource };

export function BreakglassPoliciesScreen() {
  const canWrite = useCan(PERM);
  const list = useBreakglassPolicies();
  const [view, setView] = useState<View>({ kind: 'none' });

  const columns: Column<BreakglassPolicyResource>[] = [
    { header: 'Name', cell: (r) => r.name },
    { header: 'Origin', cell: (r) => <OriginBadge origin={r.origin} /> },
    { header: 'Version', cell: (r) => r.version, align: 'right' },
  ];

  return (
    <>
      <CrudScreen
        title="Break-glass policies"
        description={`Named records that break-glass activations reference. ${FIXED_BEHAVIOUR}`}
        newLabel="New break-glass policy…"
        canWrite={canWrite}
        onNew={() => {
          setView({ kind: 'new' });
        }}
        list={list}
        columns={columns}
        rowKey={(r) => r.id}
        caption="Break-glass policies"
        emptyTitle="No break-glass policies yet."
        onRowClick={(row) => {
          setView({ kind: 'detail', row });
        }}
      />

      {view.kind === 'detail' && (
        <BreakglassDetail
          row={view.row}
          canWrite={canWrite}
          onDelete={() => {
            setView({ kind: 'delete', row: view.row });
          }}
          onClose={() => {
            setView({ kind: 'none' });
          }}
        />
      )}

      {view.kind === 'new' && (
        <BreakglassForm
          onClose={() => {
            setView({ kind: 'none' });
          }}
        />
      )}

      {view.kind === 'delete' && (
        <BreakglassDelete
          row={view.row}
          onClose={() => {
            setView({ kind: 'none' });
          }}
        />
      )}
    </>
  );
}

function BreakglassDetail({
  row,
  canWrite,
  onDelete,
  onClose,
}: {
  row: BreakglassPolicyResource;
  canWrite: boolean;
  onDelete: () => void;
  onClose: () => void;
}) {
  return (
    <Dialog
      title={row.name}
      onClose={onClose}
      footer={
        canWrite ? (
          <Button variant="danger" onClick={onDelete}>
            Delete
          </Button>
        ) : undefined
      }
    >
      <DetailList>
        <Detail label="Name">{row.name}</Detail>
        <Detail label="Origin">
          <OriginBadge origin={row.origin} />
        </Detail>
        <Detail label="Version">{row.version}</Detail>
        <Detail label="Created">
          <Time value={row.createdAt} />
        </Detail>
        <Detail label="Updated">
          <Time value={row.updatedAt} />
        </Detail>
      </DetailList>
      <p className="muted">{FIXED_BEHAVIOUR}</p>
    </Dialog>
  );
}

function BreakglassForm({ onClose }: { onClose: () => void }) {
  const create = useCreateBreakglassPolicy();
  const [name, setName] = useState('');

  return (
    <FormDialog
      title="New break-glass policy"
      pending={create.isPending}
      error={create.error}
      submitDisabled={name.trim() === ''}
      onSubmit={() => {
        create.mutate({ name }, { onSuccess: onClose });
      }}
      onClose={onClose}
    >
      <TextField label="Name" required value={name} onChange={setName} />
      <p className="muted">{FIXED_BEHAVIOUR}</p>
    </FormDialog>
  );
}

function BreakglassDelete({
  row,
  onClose,
}: {
  row: BreakglassPolicyResource;
  onClose: () => void;
}) {
  const del = useDeleteBreakglassPolicy();
  return (
    <ConfirmDialog
      title={`Delete break-glass policy “${row.name}”?`}
      confirmLabel="Delete"
      pending={del.isPending}
      error={del.error}
      onConfirm={() => {
        del.mutate(row.id, { onSuccess: onClose });
      }}
      onClose={onClose}
    >
      <p>Removes this break-glass policy. Existing sessions are unaffected.</p>
    </ConfirmDialog>
  );
}
