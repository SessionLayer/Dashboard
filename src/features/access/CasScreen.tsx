import { useState } from 'react';

import {
  Badge,
  Button,
  ConfirmDialog,
  Detail,
  DetailList,
  Dialog,
  FormActions,
  PageHeader,
  ProblemAlert,
  SelectField,
  TextField,
  Time,
  enumOptions,
  type BadgeTone,
  type Column,
} from '../../ui';
import { useCan } from '../../auth/AuthContext';
import type {
  CaAlgorithm,
  CaBackend,
  CaKind,
  CaResource,
  CaRotationState,
} from '../../api/types';
import { CaPublicKeyPanel } from './CaPublicKeyPanel';
import { CaRotationPanel } from './CaRotationPanel';
import { CrudList, MutationError, OriginBadge } from './common';
import {
  useCas,
  useCreateCa,
  useDeleteCa,
  useRotateCa,
  useUpdateCa,
} from './hooks';

const CA_KIND_OPTIONS = enumOptions<CaKind>({
  user: 'user',
  session: 'session',
  host: 'host',
});

const CA_BACKEND_OPTIONS = enumOptions<CaBackend>({
  local: 'local',
  aws_kms: 'aws_kms',
  azure_keyvault: 'azure_keyvault',
  vault: 'vault',
  external: 'external',
});

// `external` never signs: only the user CA can be one, and the Control Plane
// refuses it for any other kind with a 422.
function backendOptions(caKind: CaKind) {
  return caKind === 'user'
    ? CA_BACKEND_OPTIONS
    : CA_BACKEND_OPTIONS.filter((option) => option.value !== 'external');
}

const BACKEND_HINT =
  "Four backends sign. A key service (aws_kms, azure_keyvault, or vault for a HashiCorp Vault or OpenBao SSH secrets engine) also has to be configured on the Control Plane, which this screen cannot see, so a backend offered here can still come back 422. external never signs: it holds the user CA's public key when that CA runs elsewhere, such as step-ca or a Vault or OpenBao SSH engine the Control Plane has no credentials for.";

const EXTERNAL_KEY_HINT =
  "Paste step-ca's ssh_user_ca_key.pub, or a Vault SSH engine's /v1/<mount>/public_key. ECDSA only; the comment is not kept.";

// The Control Plane's rule for an external CA key: one OpenSSH line, an ECDSA
// key type, the base64 key, and an optional comment. It also checks the key
// itself; this only catches a paste of the wrong thing before it is sent.
const EXTERNAL_CA_KEY =
  /^ecdsa-sha2-nistp(?:256|384|521)[ \t]+[A-Za-z0-9+/]+={0,2}(?:[ \t].*)?$/;

function looksLikeVersionedKeyVaultReference(ref: string): boolean {
  let url: URL;
  try {
    url = new URL(ref);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username !== '' || url.password !== '') {
    return false;
  }
  const [kind, name, version, extra] = url.pathname
    .split('/')
    .filter((s) => s !== '');
  if (
    kind !== 'keys' ||
    name === undefined ||
    version === undefined ||
    extra !== undefined
  ) {
    return false;
  }
  return name !== '.' && name !== '..' && version !== '.' && version !== '..';
}

// The Control Plane's rule for a vault reference, `<mount>/roles/<role>`: the
// role is the segment after the last `/roles/`, and every segment starts with a
// letter, digit or `_`, then letters, digits, `_`, `.`, `@` or `-`.
const VAULT_PATH_SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9_.@-]*$/;

function looksLikeVaultSshReference(ref: string): boolean {
  const split = ref.lastIndexOf('/roles/');
  if (split <= 0) return false;
  const mount = ref.slice(0, split);
  const role = ref.slice(split + '/roles/'.length);
  return (
    mount.length <= 256 &&
    mount.split('/').every((segment) => VAULT_PATH_SEGMENT.test(segment)) &&
    role.length <= 128 &&
    VAULT_PATH_SEGMENT.test(role)
  );
}

function looksLikeKmsKeyArn(ref: string): boolean {
  return /^arn:[a-z0-9-]+:kms:[a-z0-9-]+:\d{12}:key\/(?:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|mrk-[0-9a-f]{32})$/.test(
    ref,
  );
}

function keyReferenceError(
  backend: CaBackend,
  keyReference: string,
): string | undefined {
  const trimmed = keyReference.trim();
  if (backend === 'azure_keyvault') {
    if (trimmed === '') {
      return 'Required for azure_keyvault: a versioned Key Vault key identifier.';
    }
    if (!looksLikeVersionedKeyVaultReference(trimmed)) {
      return 'Must be a versioned Key Vault key identifier: https://<vault>/keys/<name>/<version>.';
    }
  }
  if (backend === 'aws_kms') {
    if (trimmed === '') {
      return 'Required for aws_kms: a KMS key ARN.';
    }
    if (trimmed.includes(':alias/')) {
      return 'An alias ARN is refused — an alias can be repointed at another key without the Control Plane seeing it. Name the key ARN: arn:aws:kms:<region>:<account>:key/<key-id>.';
    }
    if (!looksLikeKmsKeyArn(trimmed)) {
      return 'Must be a KMS key ARN: arn:aws:kms:<region>:<account>:key/<key-id>.';
    }
  }
  if (backend === 'vault') {
    if (trimmed === '') {
      return 'Required for vault: the SSH engine role, as <mount>/roles/<role>.';
    }
    if (!looksLikeVaultSshReference(trimmed)) {
      return 'Must be an SSH engine role path: <mount>/roles/<role>, e.g. ssh-session/roles/session.';
    }
  }
  if (backend === 'external') {
    if (trimmed === '') {
      return "Required for external: the CA's ECDSA public key, one OpenSSH line.";
    }
    if (/^(?:ssh-ed25519|ssh-rsa|sk-)/.test(trimmed)) {
      return 'An external CA key must be ECDSA (P-256, P-384 or P-521): Ed25519 and RSA CA keys are not accepted in 1.0.';
    }
    if (!EXTERNAL_CA_KEY.test(trimmed)) {
      return "Must be the CA's ECDSA public key, one OpenSSH line: ecdsa-sha2-nistp256 AAAA… [comment].";
    }
  }
  return undefined;
}

// Every `CaAlgorithm` member: the contract admits exactly the curves a signer
// can be assembled for. A backend that supports fewer answers 422.
const CA_ALGORITHM_OPTIONS: readonly { value: CaAlgorithm; label: string }[] = [
  { value: 'ecdsa-p256', label: 'ecdsa-p256' },
  { value: 'ecdsa-p384', label: 'ecdsa-p384' },
  { value: 'ecdsa-p521', label: 'ecdsa-p521' },
];

const ALGORITHM_HINT =
  'A key-service backend may support fewer curves than local: azure_keyvault signs with P-256 only.';

const ROTATION_TONE: Record<CaRotationState, BadgeTone> = {
  incoming: 'info',
  active: 'pass',
  outgoing: 'warn',
  expired: 'fail',
};

// While a CA's key is in its kind's trusted set, the Control Plane refuses an
// edit or a delete (409): the key changes only by rotation, and the CA leaves
// the set only by an abandon (incoming) or a drain (outgoing).
const IN_TRUSTED_SET: Record<CaRotationState, string | undefined> = {
  incoming:
    'This CA is incoming: its key is in the trusted set. Promote it, or abandon it, in the trusted set below.',
  active:
    'This CA is active: it signs, and a kind always keeps a signer. Rotate to replace its key.',
  outgoing:
    'This CA is outgoing: its key still verifies the certificates it signed. Drain it in the trusted set below once they have expired.',
  expired: undefined,
};

type Dialog =
  | { kind: 'create' }
  | { kind: 'detail'; row: CaResource }
  | { kind: 'edit'; row: CaResource }
  | { kind: 'delete'; row: CaResource }
  | { kind: 'rotate'; row: CaResource };

function CaForm({
  existing,
  onDone,
}: {
  existing?: CaResource;
  onDone: () => void;
}) {
  const create = useCreateCa();
  const update = useUpdateCa();
  const [name, setName] = useState(existing?.name ?? '');
  const [caKind, setCaKind] = useState<CaKind>(existing?.caKind ?? 'user');
  const [backend, setBackend] = useState<CaBackend>(
    existing?.backend ?? 'local',
  );
  const [keyReference, setKeyReference] = useState(
    existing?.keyReference ?? '',
  );
  const [algorithm, setAlgorithm] = useState<CaAlgorithm>(
    existing?.algorithm ?? 'ecdsa-p256',
  );

  const pending = create.isPending || update.isPending;
  const keyReferenceProblem = keyReferenceError(backend, keyReference);
  const kind = existing?.caKind ?? caKind;

  const changeKind = (next: CaKind) => {
    setCaKind(next);
    if (next !== 'user' && backend === 'external') {
      setBackend('local');
    }
  };

  const submit = () => {
    if (existing) {
      update.mutate(
        {
          id: existing.id,
          body: { backend, keyReference, algorithm, version: existing.version },
        },
        { onSuccess: onDone },
      );
    } else {
      create.mutate(
        { name, caKind, backend, keyReference, algorithm },
        { onSuccess: onDone },
      );
    }
  };

  return (
    <div className="form">
      {existing === undefined ? (
        <>
          <TextField label="Name" value={name} onChange={setName} required />
          <SelectField
            label="CA kind"
            value={caKind}
            onChange={changeKind}
            options={CA_KIND_OPTIONS}
            required
          />
        </>
      ) : (
        <p className="muted">
          The name and CA kind are immutable; rotate to roll the key.
        </p>
      )}
      <SelectField
        label="Backend"
        value={backend}
        onChange={setBackend}
        options={backendOptions(kind)}
        required
        hint={BACKEND_HINT}
      />
      <TextField
        label="Key reference"
        value={keyReference}
        onChange={setKeyReference}
        required
        error={keyReferenceProblem}
        hint={
          backend === 'external'
            ? EXTERNAL_KEY_HINT
            : 'A backend key handle/reference only — never private key material.'
        }
      />
      <SelectField
        label="Algorithm"
        value={algorithm}
        onChange={setAlgorithm}
        options={CA_ALGORITHM_OPTIONS}
        required
        hint={ALGORITHM_HINT}
      />
      <MutationError error={existing ? update.error : create.error} />
      <FormActions>
        <Button variant="ghost" onClick={onDone} disabled={pending}>
          Cancel
        </Button>
        <Button
          variant="primary"
          onClick={submit}
          disabled={pending || keyReferenceProblem !== undefined}
        >
          {pending ? 'Saving…' : existing ? 'Save changes' : 'Create CA'}
        </Button>
      </FormActions>
    </div>
  );
}

function CaDetail({ row }: { row: CaResource }) {
  return (
    <DetailList>
      <Detail label="Name">{row.name}</Detail>
      <Detail label="Kind">
        <Badge tone="neutral">{row.caKind}</Badge>
      </Detail>
      <Detail label="Backend">{row.backend}</Detail>
      <Detail
        label={row.backend === 'external' ? 'Public key' : 'Key reference'}
      >
        {row.keyReference}
      </Detail>
      <Detail label="Algorithm">{row.algorithm}</Detail>
      <Detail label="Rotation state">
        <Badge tone={ROTATION_TONE[row.rotationState]}>
          {row.rotationState}
        </Badge>
      </Detail>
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
  );
}

function RotateCaBody({
  row,
  onDone,
}: {
  row: CaResource;
  onDone: () => void;
}) {
  const rotate = useRotateCa();
  const [algorithm, setAlgorithm] = useState<CaAlgorithm | ''>('');
  const [backend, setBackend] = useState<CaBackend | ''>('');
  const [keyReference, setKeyReference] = useState('');

  const resolvedBackend = backend === '' ? row.backend : backend;
  const keyReferenceProblem = keyReferenceError(resolvedBackend, keyReference);
  const keyServiceBackend =
    resolvedBackend === 'azure_keyvault' ||
    resolvedBackend === 'aws_kms' ||
    resolvedBackend === 'vault';
  const external = resolvedBackend === 'external';
  const keyReferenceHint =
    resolvedBackend === 'azure_keyvault'
      ? 'Required for azure_keyvault: the versioned key the operator provisioned in the vault, e.g. https://<vault>.vault.azure.net/keys/<name>/<version>.'
      : resolvedBackend === 'aws_kms'
        ? 'Required for aws_kms: the ARN of the key the operator created in KMS, e.g. arn:aws:kms:us-east-1:123456789012:key/<key-id>.'
        : resolvedBackend === 'vault'
          ? 'Required for vault: the SSH secrets engine role the Control Plane signs with, as <mount>/roles/<role>, e.g. ssh-session/roles/session.'
          : external
            ? `Required for external: the CA's ECDSA public key. ${EXTERNAL_KEY_HINT}`
            : 'Optional backend-provisioned handle; never private material.';
  const backendHint =
    backend === 'external'
      ? `${BACKEND_HINT} Overriding this onto external trusts the CA whose public key you paste for user-certificate login; the Control Plane never signs with it, and refuses it until sessionlayer.ca.external.user-cert.key-id-pattern is set.`
      : keyServiceBackend && backend !== ''
        ? `${BACKEND_HINT} Overriding this is how a CA is adopted onto ${resolvedBackend} — the new key arrives as incoming, and the current key keeps signing until you promote.`
        : BACKEND_HINT;

  const confirm = () => {
    rotate.mutate(
      {
        id: row.id,
        body: {
          algorithm: algorithm === '' ? undefined : algorithm,
          backend: backend === '' ? undefined : backend,
          keyReference: keyReference.trim() === '' ? undefined : keyReference,
        },
      },
      { onSuccess: onDone },
    );
  };

  return (
    <Dialog
      title={`Rotate CA "${row.name}"?`}
      onClose={onDone}
      footer={
        <>
          <Button variant="ghost" onClick={onDone} disabled={rotate.isPending}>
            Cancel
          </Button>
          <Button
            variant="primary"
            onClick={confirm}
            disabled={rotate.isPending || keyReferenceProblem !== undefined}
          >
            {rotate.isPending ? 'Working…' : 'Rotate'}
          </Button>
        </>
      }
    >
      <p>
        Provisions a new key as incoming. It does not sign yet: the current key
        stays active. Distribute the kind&apos;s trusted keys, then promote the
        incoming CA under Rotation.
      </p>
      <SelectField
        label="Backend"
        value={backend}
        onChange={setBackend}
        options={[
          { value: '', label: `Keep current backend (${row.backend})` },
          ...backendOptions(row.caKind),
        ]}
        hint={backendHint}
      />
      <SelectField
        label="Algorithm override"
        value={algorithm}
        onChange={setAlgorithm}
        options={[
          { value: '', label: 'Keep current algorithm' },
          ...CA_ALGORITHM_OPTIONS,
        ]}
        hint={
          external
            ? "Leave unset for external: the key's own curve is used, and a value naming another curve is refused."
            : ALGORITHM_HINT
        }
      />
      <TextField
        label="Incoming key reference"
        value={keyReference}
        onChange={setKeyReference}
        required={keyServiceBackend || external}
        error={keyReferenceProblem}
        hint={keyReferenceHint}
      />
      {rotate.error !== null && <ProblemAlert error={rotate.error} />}
    </Dialog>
  );
}

export function CasScreen() {
  const canManage = useCan('ca:manage');
  const canRotate = useCan('ca:rotate');
  const canEnroll = useCan('node:enroll');
  const cas = useCas();
  const del = useDeleteCa();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const close = () => {
    setDialog(null);
    del.reset();
  };

  const columns: Column<CaResource>[] = [
    { header: 'Name', cell: (r) => r.name },
    { header: 'Kind', cell: (r) => r.caKind },
    { header: 'Backend', cell: (r) => r.backend },
    { header: 'Algorithm', cell: (r) => r.algorithm },
    {
      header: 'Rotation',
      cell: (r) => (
        <Badge tone={ROTATION_TONE[r.rotationState]}>{r.rotationState}</Badge>
      ),
    },
    { header: 'Origin', cell: (r) => <OriginBadge origin={r.origin} /> },
    {
      header: 'Actions',
      align: 'right',
      cell: (r) =>
        canRotate ? (
          <Button
            size="sm"
            variant="info"
            onClick={(e) => {
              e.stopPropagation();
              setDialog({ kind: 'rotate', row: r });
            }}
          >
            Rotate
          </Button>
        ) : null,
    },
  ];

  return (
    <section>
      <PageHeader
        title="Certificate authorities"
        description="Per-CA backend and key reference. Private key material is never exposed."
        actions={
          canManage ? (
            <Button
              variant="primary"
              onClick={() => {
                setDialog({ kind: 'create' });
              }}
            >
              New CA…
            </Button>
          ) : undefined
        }
      />
      <CrudList
        list={cas}
        columns={columns}
        rowKey={(r) => r.id}
        caption="Certificate authorities"
        emptyTitle="No certificate authorities yet"
        onRowClick={(row) => {
          setDialog({ kind: 'detail', row });
        }}
      />

      <CaRotationPanel />

      {canEnroll && <CaPublicKeyPanel />}

      {dialog?.kind === 'create' && (
        <Dialog title="New certificate authority" onClose={close}>
          <CaForm onDone={close} />
        </Dialog>
      )}
      {dialog?.kind === 'edit' && (
        <Dialog title={`Edit CA "${dialog.row.name}"`} onClose={close}>
          <CaForm existing={dialog.row} onDone={close} />
        </Dialog>
      )}
      {dialog?.kind === 'detail' && (
        <Dialog title={dialog.row.name} onClose={close}>
          <CaDetail row={dialog.row} />
          {IN_TRUSTED_SET[dialog.row.rotationState] !== undefined && (
            <p className="muted">{IN_TRUSTED_SET[dialog.row.rotationState]}</p>
          )}
          <FormActions>
            {canManage && dialog.row.rotationState === 'expired' && (
              <Button
                onClick={() => {
                  setDialog({ kind: 'edit', row: dialog.row });
                }}
              >
                Edit
              </Button>
            )}
            {canRotate && (
              <Button
                onClick={() => {
                  setDialog({ kind: 'rotate', row: dialog.row });
                }}
              >
                Rotate
              </Button>
            )}
            {canManage && dialog.row.rotationState === 'expired' && (
              <Button
                variant="danger"
                onClick={() => {
                  setDialog({ kind: 'delete', row: dialog.row });
                }}
              >
                Delete
              </Button>
            )}
          </FormActions>
        </Dialog>
      )}
      {dialog?.kind === 'rotate' && (
        <RotateCaBody row={dialog.row} onDone={close} />
      )}
      {dialog?.kind === 'delete' && (
        <ConfirmDialog
          title={`Delete CA "${dialog.row.name}"?`}
          confirmLabel="Delete"
          pending={del.isPending}
          error={del.error}
          onConfirm={() => {
            del.mutate(dialog.row.id, { onSuccess: close });
          }}
          onClose={close}
        >
          <p>
            Deletes the expired CA&apos;s configuration. Its key left the
            trusted set when it was drained.
          </p>
        </ConfirmDialog>
      )}
    </section>
  );
}
