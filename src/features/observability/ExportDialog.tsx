import { useEffect, useRef, useState } from 'react';

import { Button, Dialog, LoadingState } from '../../ui';
import { ProblemError } from '../../api/problem';
import type { RecordingResource } from '../../api/types';
import type { CustomerKeyState } from './customerKey';
import { KeyInput } from './KeyInput';
import {
  downloadBytes,
  loadExportBytes,
  RecordingRejectedError,
} from './replay';
import { RecordingVerdict } from './RecordingVerdict';
import { verdictOf, type Verdict } from './verdict';

function exportErrorMessage(error: unknown): string {
  if (error instanceof ProblemError) return error.message;
  if (error instanceof Error) return error.message;
  return 'The recording could not be exported.';
}

/** A read that is not a complete, authenticated recording, held for a second click. */
interface Held {
  bytes: Uint8Array;
  name: string;
}

export function ExportDialog({
  recording,
  keyState,
  onClose,
}: {
  recording: RecordingResource;
  keyState: CustomerKeyState;
  onClose: () => void;
}) {
  const { key } = keyState;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [verdict, setVerdict] = useState<Verdict | undefined>();
  const [done, setDone] = useState<string | undefined>();
  // A read that may be shown but is not a complete, authenticated recording
  // is only downloaded on a second, explicit request, under a name that says
  // what it is (INCOMPLETE, NOT-AUTHENTICATED).
  const [held, setHeld] = useState<Held | undefined>();

  const cancelled = useRef(false);
  useEffect(() => {
    cancelled.current = false;
    return () => {
      cancelled.current = true;
    };
  }, []);

  const save = (bytes: Uint8Array, filename: string) => {
    downloadBytes(bytes, filename);
    setDone(filename);
  };

  const run = () => {
    if (key === undefined) return;
    setBusy(true);
    setError(undefined);
    setVerdict(undefined);
    setHeld(undefined);
    setDone(undefined);
    void loadExportBytes(recording.id, [key])
      .then((r) => {
        if (cancelled.current) return;
        const v = verdictOf(r, key.kidHex);
        setVerdict(v);
        const { authenticated, structure } = r.result;
        if (authenticated && structure.kind === 'complete') {
          save(r.bytes, `${recording.id}.cast`);
        } else if (authenticated && structure.kind === 'truncated') {
          save(r.bytes, `${recording.id}.TRUNCATED.cast`);
        } else {
          const name = [
            recording.id,
            structure.kind === 'incomplete' ? 'INCOMPLETE' : undefined,
            authenticated ? undefined : 'NOT-AUTHENTICATED',
            'cast',
          ]
            .filter((part) => part !== undefined)
            .join('.');
          setHeld({ bytes: r.bytes, name });
        }
      })
      .catch((e: unknown) => {
        if (cancelled.current) return;
        if (e instanceof RecordingRejectedError) {
          setVerdict(verdictOf(e.verified, key.kidHex));
        } else {
          setError(e);
        }
      })
      .finally(() => {
        if (!cancelled.current) setBusy(false);
      });
  };

  return (
    <Dialog
      title="Export recording"
      onClose={onClose}
      size="wide"
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={busy}>
            Close
          </Button>
          {held !== undefined && (
            <Button
              variant="danger"
              onClick={() => {
                save(held.bytes, held.name);
                setHeld(undefined);
              }}
            >
              Download as {held.name}
            </Button>
          )}
          <Button
            variant="primary"
            onClick={run}
            disabled={key === undefined || busy}
          >
            {busy ? 'Decrypting…' : 'Download .cast'}
          </Button>
        </>
      }
    >
      <div className="replay-dialog">
        <KeyInput keyState={keyState} />
        <p className="muted">
          Exports the decrypted asciicast to your machine as{' '}
          <code>{recording.id}.cast</code> once it is authenticated against the
          Control Plane record. Decryption happens in this browser; the key is
          never uploaded.
        </p>
        {busy && <LoadingState label="Decrypting and verifying…" />}
        {verdict !== undefined && <RecordingVerdict verdict={verdict} />}
        {done !== undefined && !busy && (
          <p className="export-done">Downloaded {done}</p>
        )}
        {error !== undefined && (
          <div className="state state-error" role="alert">
            <p className="state-title error">Export failed</p>
            <p className="muted">{exportErrorMessage(error)}</p>
          </div>
        )}
      </div>
    </Dialog>
  );
}
