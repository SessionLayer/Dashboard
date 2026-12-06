import {
  AsyncList,
  Badge,
  CopyButton,
  Detail,
  DetailList,
  enumMembers,
  type BadgeTone,
} from '../../ui';
import type { CaKind, CaRotationState } from '../../api/types';
import { useCaPublicKey } from './hooks';

const SSH_KINDS = enumMembers<CaKind>({
  session: true,
  user: true,
  host: true,
});

const ROTATION_TONE: Record<CaRotationState, BadgeTone> = {
  incoming: 'info',
  active: 'pass',
  outgoing: 'warn',
  expired: 'fail',
};

/**
 * Public verification material only. The internal mTLS CA is deliberately absent:
 * it is not a member of this collection and its trust anchor has its own export
 * beside the Gateway enrollment tokens.
 */
export function CaPublicKeyPanel() {
  return (
    <section className="subsection">
      <header className="page-header">
        <div>
          <h2 className="page-title">CA public keys</h2>
          <p className="page-description muted">
            Every key each SSH CA kind trusts, as OpenSSH authorized-key lines:
            the incoming key of a rotation in progress, the active key, and an
            outgoing key not yet drained. Install all of the session CA&apos;s
            lines into every node&apos;s <code>TrustedUserCAKeys</code> before
            you promote, then check each fingerprint against{' '}
            <code>ssh-keygen -l</code> on the node.
          </p>
        </div>
      </header>
      {SSH_KINDS.map((kind) => (
        <CaPublicKeyRow key={kind} caKind={kind} />
      ))}
    </section>
  );
}

function CaPublicKeyRow({ caKind }: { caKind: CaKind }) {
  const { data, isPending, isError, error } = useCaPublicKey(caKind);

  return (
    <div className="subsection">
      <h3 className="page-title">{caKind} CA</h3>
      <AsyncList
        isPending={isPending}
        isError={isError}
        error={error}
        isEmpty={false}
        emptyTitle={`No ${caKind} CA.`}
      >
        {data !== undefined && (
          <DetailList>
            <Detail label="Algorithm">
              <span className="cluster">
                <code>{data.algorithm}</code>
                <Badge tone={ROTATION_TONE[data.rotationState]}>
                  {data.rotationState}
                </Badge>
              </span>
            </Detail>
            <Detail label="Fingerprint">
              <span className="cluster">
                <code className="secret-value">{data.fingerprint}</code>
                <CopyButton value={data.fingerprint} label="Copy fingerprint" />
              </span>
            </Detail>
            <Detail label="OpenSSH public key">
              <span className="cluster">
                <CopyButton
                  value={data.opensshPublicKey}
                  label="Copy OpenSSH line"
                />
              </span>
              <pre
                className="code-block"
                aria-label={`${caKind} CA OpenSSH public key`}
              >
                <code>{data.opensshPublicKey}</code>
              </pre>
            </Detail>
            <Detail label="Trusted keys">
              <span className="cluster">
                <CopyButton
                  value={data.trusted
                    .map((key) => key.opensshPublicKey)
                    .join('\n')}
                  label="Copy every trusted line"
                />
              </span>
              <ul aria-label={`${caKind} CA trusted keys`}>
                {data.trusted.map((key) => (
                  <li key={key.fingerprint} className="cluster">
                    <Badge tone={ROTATION_TONE[key.rotationState]}>
                      {key.rotationState}
                    </Badge>
                    <code className="secret-value">{key.fingerprint}</code>
                  </li>
                ))}
              </ul>
            </Detail>
          </DetailList>
        )}
      </AsyncList>
    </div>
  );
}
