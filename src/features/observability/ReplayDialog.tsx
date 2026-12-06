import { useEffect, useState } from 'react';

import { Dialog, LoadingState, ProblemAlert } from '../../ui';
import { ProblemError } from '../../api/problem';
import type { Asciicast } from '../../crypto/asciicast';
import type { RecordingResource } from '../../api/types';
import type { CustomerKeyState } from './customerKey';
import { KeyInput } from './KeyInput';
import { loadReplayCast, RecordingRejectedError } from './replay';
import { ReplayPlayer } from './ReplayPlayer';
import { RecordingVerdict } from './RecordingVerdict';
import { verdictOf, type Verdict } from './verdict';

function ReplayError({
  error,
  loadedKid,
}: {
  error: unknown;
  loadedKid: string | undefined;
}) {
  if (error instanceof ProblemError) return <ProblemAlert error={error} />;
  if (error instanceof RecordingRejectedError) {
    return <RecordingVerdict verdict={verdictOf(error.verified, loadedKid)} />;
  }
  return (
    <div className="state state-error" role="alert">
      <p className="state-title error">Replay failed</p>
      <p className="muted">
        {error instanceof Error
          ? error.message
          : 'The recording could not be replayed.'}
      </p>
    </div>
  );
}

export function ReplayDialog({
  recording,
  keyState,
  onClose,
}: {
  recording: RecordingResource;
  keyState: CustomerKeyState;
  onClose: () => void;
}) {
  const { key } = keyState;
  const [loaded, setLoaded] = useState<
    { cast: Asciicast; verdict: Verdict } | undefined
  >();
  const [error, setError] = useState<unknown>();
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (key === undefined) return;
    let cancelled = false;
    // The decrypt runs in an async function so state transitions happen off the
    // synchronous effect body. Plaintext stays in this dialog's local state
    // (cleared on unmount) - never a shared cache.
    const run = async () => {
      setLoading(true);
      setError(undefined);
      setLoaded(undefined);
      try {
        const r = await loadReplayCast(recording.id, [key]);
        if (!cancelled) {
          setLoaded({ cast: r.cast, verdict: verdictOf(r, key.kidHex) });
          setLoading(false);
        }
      } catch (e) {
        if (!cancelled) {
          setError(e);
          setLoading(false);
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [recording.id, key]);

  const title = `Replay — ${recording.identity ?? recording.sessionId}`;

  return (
    <Dialog title={title} onClose={onClose} size="wide">
      <div className="replay-dialog">
        <KeyInput keyState={keyState} />

        {key === undefined ? (
          <p className="muted">
            Load your customer private key above to decrypt and replay this
            recording.
          </p>
        ) : (
          <>
            {loading && <LoadingState label="Decrypting and verifying…" />}
            {error !== undefined && (
              <ReplayError error={error} loadedKid={key.kidHex} />
            )}
            {loaded !== undefined && (
              <>
                <RecordingVerdict verdict={loaded.verdict} />
                {loaded.cast.problems.length > 0 && (
                  <div className="payload-problems" role="note">
                    <p className="state-title">
                      The payload does not conform to the recording format; the
                      records around these play as recorded:
                    </p>
                    <ul>
                      {loaded.cast.problems.map((p) => (
                        <li key={p}>{p}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <ReplayPlayer cast={loaded.cast} />
              </>
            )}
          </>
        )}
      </div>
    </Dialog>
  );
}
