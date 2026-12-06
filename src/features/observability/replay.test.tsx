import { delay, http, HttpResponse } from 'msw';
import { fireEvent, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { renderWithProviders } from '../../test/utils';
import { server } from '../../test/server';
import { cp, ok, page } from '../../test/msw';
import {
  anchorFor,
  asciicastPayload,
  generateCustomerKeypair,
  sealRecording,
  type CustomerKeypair,
} from '../../test/recordingFixture';
import { importCustomerKey } from '../../crypto/slrec';
import type { RecordingResource } from '../../api/types';
import { RecordingsScreen } from './RecordingsScreen';
import {
  decodePayload,
  loadExportBytes,
  RecordingRejectedError,
} from './replay';

const REC_ID = '11111111-1111-1111-1111-111111111111';
const MARKER =
  '{"type":"file-transfer","operation":"read","path":"/etc/hosts","direction":"download","size":312,"sha256":""}';
const CAST = asciicastPayload(
  REC_ID,
  [
    [0.1, 'o', '$ whoami\r\n'],
    [0.2, 'i', 'secretpw\r'],
    [0.3, 'o', 'admin\r\n'],
    [0.4, 'm', MARKER],
  ],
  { width: 80, height: 10 },
);
const MARKER_LABEL = 'read /etc/hosts (312 bytes)';

const BASE: RecordingResource = {
  id: REC_ID,
  sessionId: '22222222-2222-2222-2222-222222222222',
  identity: 'alice',
  nodeId: '33333333-3333-3333-3333-333333333333',
  format: 'asciicast-v2',
  status: 'finalized',
  wormMode: 'governance',
  legalHold: false,
  retentionUntil: '2027-01-01T00:00:00Z',
  startedAt: '2026-07-01T00:00:00Z',
  endedAt: '2026-07-01T00:05:00Z',
  createdAt: '2026-07-01T00:00:00Z',
};

const OBJ_URL = 'https://obj.test/rec';

interface Served {
  pair: CustomerKeypair;
  object: Uint8Array;
  record: RecordingResource;
}

/** Seal CAST, and build the Control Plane record the Gateway would report. */
async function sealed(
  overrides: Partial<RecordingResource> = {},
): Promise<Served> {
  const pair = await generateCustomerKeypair();
  const object = await sealRecording(pair.point, CAST, {
    chunkSizes: [30, 25],
  });
  const record: RecordingResource = {
    ...BASE,
    ...(await anchorFor(object, CAST, pair.point)),
    ...overrides,
  };
  return { pair, object, record };
}

/** Serve `record` from the Control Plane and `body` from the object store. */
function serve(record: RecordingResource, body: Uint8Array): void {
  const signed = () =>
    ok({ url: OBJ_URL, method: 'GET', expiresAt: '2030-01-01T00:00:00Z' });
  server.use(
    http.get(cp('/v1/recordings'), () => page([record])),
    http.get(cp('/v1/recordings/:id'), () => ok(record)),
    http.post(cp('/v1/recordings/:id/replay'), signed),
    http.post(cp('/v1/recordings/:id/export'), signed),
    http.get(OBJ_URL, () => HttpResponse.arrayBuffer(body.slice().buffer)),
  );
}

function keyFile(pem: string): File {
  return new File([pem], 'customer.pem', { type: 'application/x-pem-file' });
}

async function loadKeyIntoScreen(pem: string): Promise<void> {
  const input = screen.getByLabelText(/Customer private key/i);
  fireEvent.change(input, { target: { files: [keyFile(pem)] } });
  await screen.findByText('Key loaded');
}

async function openReplay(pem: string): Promise<void> {
  renderWithProviders(<RecordingsScreen />, {
    authenticated: true,
    permissions: ['recording:replay'],
  });
  await loadKeyIntoScreen(pem);
  fireEvent.click(await screen.findByRole('button', { name: 'Replay' }));
}

function captureDownloads(): { names: string[] } {
  const captured = { names: [] as string[] };
  Object.defineProperty(URL, 'createObjectURL', {
    value: vi.fn(() => 'blob:mock'),
    configurable: true,
  });
  Object.defineProperty(URL, 'revokeObjectURL', {
    value: vi.fn(),
    configurable: true,
  });
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    captured.names.push(this.download);
  });
  return captured;
}

async function openExport(pem: string): Promise<void> {
  renderWithProviders(<RecordingsScreen />, {
    authenticated: true,
    permissions: ['recording:export'],
  });
  await loadKeyIntoScreen(pem);
  fireEvent.click(await screen.findByRole('button', { name: 'Export' }));
  fireEvent.click(
    await screen.findByRole('button', { name: 'Download .cast' }),
  );
}

describe('recording replay (client-side read and verification)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('plays an authenticated recording and says it is authenticated', async () => {
    const { pair, object, record } = await sealed();
    serve(record, object);
    await openReplay(pair.privateKeyPem);

    expect(await screen.findByText(MARKER_LABEL)).toBeInTheDocument();
    expect(screen.getByText('AUTHENTICATED')).toBeInTheDocument();
    expect(
      screen.getByText(/against the Control Plane record/),
    ).toBeInTheDocument();
    fireEvent.change(screen.getByRole('slider', { name: 'Seek recording' }), {
      target: { value: '999' },
    });
    expect(await screen.findByText('admin')).toBeInTheDocument();
  });

  it('refuses the wrong key by name, and shows nothing', async () => {
    const { object, record } = await sealed();
    const other = await generateCustomerKeypair();
    serve(record, object);
    await openReplay(other.privateKeyPem);

    expect(
      await screen.findByText('Wrong key for this recording.'),
    ).toBeInTheDocument();
    expect(
      screen.getByText(
        new RegExp(`sealed to the key with ID ${record.kid ?? ''}`),
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText('admin')).not.toBeInTheDocument();
  });

  it('rejects an object whose content digest differs from the record', async () => {
    const { pair, object, record } = await sealed();
    // A different object of exactly the same length, sealed to the same
    // public key: anyone holding the public key can make one.
    const forged = await sealRecording(pair.point, CAST, {
      chunkSizes: [30, 25],
    });
    expect(forged.length).toBe(object.length);
    serve(record, forged);
    await openReplay(pair.privateKeyPem);

    expect(
      await screen.findByText(/does not match the Control Plane record/),
    ).toBeInTheDocument();
    expect(screen.getByText(/mismatch: content_digest/)).toBeInTheDocument();
    expect(screen.getByText('NOT AUTHENTICATED')).toBeInTheDocument();
    expect(screen.queryByText('admin')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('slider', { name: 'Seek recording' }),
    ).not.toBeInTheDocument();
  });

  it('rejects an object whose hash-chain head differs from the record', async () => {
    const { pair, object, record } = await sealed({
      hashChainHead: `sha256:${'0'.repeat(64)}`,
    });
    serve(record, object);
    await openReplay(pair.privateKeyPem);

    expect(
      await screen.findByText(/mismatch: hash_chain_head/),
    ).toBeInTheDocument();
    expect(screen.queryByText('admin')).not.toBeInTheDocument();
  });

  it('rejects a download cut short of the recorded size', async () => {
    const { pair, object, record } = await sealed();
    serve(record, object.subarray(0, object.length - 70));
    await openReplay(pair.privateKeyPem);

    expect(await screen.findByText(/mismatch: byte_len/)).toBeInTheDocument();
    expect(screen.queryByText('admin')).not.toBeInTheDocument();
  });

  it('shows an object with no final frame as INCOMPLETE and not authenticated', async () => {
    const pair = await generateCustomerKeypair();
    const object = await sealRecording(pair.point, CAST, {
      chunkSizes: [30, 25],
      omitFinal: true,
    });
    // A record with no content digest, so nothing anchors the object.
    serve({ ...BASE, status: 'failed' }, object);
    await openReplay(pair.privateKeyPem);

    expect(await screen.findByText('INCOMPLETE')).toBeInTheDocument();
    expect(screen.getByText('NOT AUTHENTICATED')).toBeInTheDocument();
    expect(screen.getByText('NO_ANCHOR')).toBeInTheDocument();
    expect(screen.getByText(/missing_final/)).toBeInTheDocument();
    expect(screen.queryByText('AUTHENTICATED')).not.toBeInTheDocument();
  });

  it('names an SLREC1 object as the pre-1.0 format', async () => {
    const { pair, record } = await sealed();
    const slrec1 = new TextEncoder().encode('SLREC1\x01\x00 pre-1.0 object');
    serve({ ...record, contentDigest: undefined }, slrec1);
    await openReplay(pair.privateKeyPem);

    expect(
      await screen.findByText(/SLREC1, the pre-1.0 recording format/),
    ).toBeInTheDocument();
    expect(screen.queryByText(/tampered/)).not.toBeInTheDocument();
  });

  it('refuses a download URL that does not address the recorded version', async () => {
    const { pair, object, record } = await sealed({ objectVersionId: 'v-7' });
    serve(record, object);
    await openReplay(pair.privateKeyPem);

    expect(
      await screen.findByText(/does not address the recorded object version/),
    ).toBeInTheDocument();
  });

  it('NEVER sends the private key to the platform and NEVER persists it', async () => {
    const { pair, object, record } = await sealed();
    const secretMarker = pair.privateKeyPem
      .replace(/-----[^-]+-----/g, '')
      .replace(/\s+/g, '')
      .slice(0, 40);

    const captured: string[] = [];
    const bodies: Promise<string>[] = [];
    const onStart = ({ request }: { request: Request }) => {
      captured.push(request.url);
      bodies.push(
        request
          .clone()
          .text()
          .catch(() => ''),
      );
    };
    server.events.on('request:start', onStart);
    serve(record, object);
    await openReplay(pair.privateKeyPem);
    await screen.findByText(MARKER_LABEL);

    server.events.removeListener('request:start', onStart);
    const allBodies = await Promise.all(bodies);
    const haystack = [...captured, ...allBodies];
    for (const text of haystack) {
      expect(text).not.toContain(secretMarker);
      expect(text).not.toContain('PRIVATE KEY');
    }
    expect(captured).toContain(OBJ_URL);
    const dumpStorage = (s: Storage): string => {
      let out = '';
      for (let i = 0; i < s.length; i++) {
        const k = s.key(i);
        if (k !== null) out += `${k}=${s.getItem(k) ?? ''}\n`;
      }
      return out;
    };
    for (const dump of [
      dumpStorage(localStorage),
      dumpStorage(sessionStorage),
    ]) {
      expect(dump).not.toContain(secretMarker);
      expect(dump).not.toContain('PRIVATE KEY');
    }
  });
});

describe('recording export', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('downloads an authenticated recording as .cast', async () => {
    const { pair, object, record } = await sealed();
    serve(record, object);
    const downloads = captureDownloads();
    await openExport(pair.privateKeyPem);

    await screen.findByText(new RegExp(`Downloaded ${REC_ID}`));
    expect(downloads.names).toEqual([`${REC_ID}.cast`]);
    expect(screen.getByText('AUTHENTICATED')).toBeInTheDocument();
  });

  it('downloads nothing when the content digest differs from the record', async () => {
    const { pair, record } = await sealed();
    const forged = await sealRecording(pair.point, CAST, {
      chunkSizes: [30, 25],
    });
    serve(record, forged);
    const downloads = captureDownloads();
    await openExport(pair.privateKeyPem);

    expect(
      await screen.findByText(/mismatch: content_digest/),
    ).toBeInTheDocument();
    expect(downloads.names).toEqual([]);
    expect(
      screen.queryByRole('button', { name: /^Download as / }),
    ).not.toBeInTheDocument();
  });

  it('downloads nothing when the hash-chain head differs from the record', async () => {
    const { pair, object, record } = await sealed({
      hashChainHead: `sha256:${'0'.repeat(64)}`,
    });
    serve(record, object);
    const downloads = captureDownloads();
    await openExport(pair.privateKeyPem);

    expect(
      await screen.findByText(/mismatch: hash_chain_head/),
    ).toBeInTheDocument();
    expect(downloads.names).toEqual([]);
  });

  it('hands over an unauthenticated read only on request, named as such', async () => {
    const { pair, object, record } = await sealed();
    serve({ ...record, contentDigest: undefined }, object);
    const downloads = captureDownloads();
    await openExport(pair.privateKeyPem);

    expect(await screen.findByText('NO_ANCHOR')).toBeInTheDocument();
    expect(downloads.names).toEqual([]);
    fireEvent.click(
      screen.getByRole('button', {
        name: `Download as ${REC_ID}.NOT-AUTHENTICATED.cast`,
      }),
    );
    expect(downloads.names).toEqual([`${REC_ID}.NOT-AUTHENTICATED.cast`]);
  });

  it('labels an authenticated TRUNCATED recording in the file name', async () => {
    const pair = await generateCustomerKeypair();
    const object = await sealRecording(pair.point, CAST, {
      status: 'truncated',
    });
    serve(
      {
        ...BASE,
        ...(await anchorFor(object, CAST, pair.point, 'truncated')),
      },
      object,
    );
    const downloads = captureDownloads();
    await openExport(pair.privateKeyPem);

    await screen.findByText(new RegExp(`Downloaded ${REC_ID}`));
    expect(downloads.names).toEqual([`${REC_ID}.TRUNCATED.cast`]);
  });

  it('loadExportBytes returns exactly the decrypted asciicast', async () => {
    const { pair, object, record } = await sealed();
    serve(record, object);
    const key = await importCustomerKey(pair.privateKeyPem);
    const r = await loadExportBytes(REC_ID, [key]);
    expect(new TextDecoder().decode(r.bytes)).toBe(CAST);
    expect(r.result.authenticated).toBe(true);
  });

  it('loadExportBytes rejects a forged object as a RecordingRejectedError', async () => {
    const { pair, record } = await sealed();
    serve(
      record,
      await sealRecording(pair.point, CAST, { chunkSizes: [30, 25] }),
    );
    const key = await importCustomerKey(pair.privateKeyPem);
    await expect(loadExportBytes(REC_ID, [key])).rejects.toBeInstanceOf(
      RecordingRejectedError,
    );
  });

  it('FAILS CLOSED with a bounded timeout when the object store hangs', async () => {
    const { pair, record } = await sealed();
    server.use(
      http.get(cp('/v1/recordings/:id'), () => ok(record)),
      http.post(cp('/v1/recordings/:id/export'), () =>
        ok({ url: OBJ_URL, method: 'GET', expiresAt: '2030-01-01T00:00:00Z' }),
      ),
      http.get(OBJ_URL, async () => {
        await delay(2000);
        return HttpResponse.arrayBuffer(new ArrayBuffer(0));
      }),
    );
    const key = await importCustomerKey(pair.privateKeyPem);
    await expect(
      loadExportBytes(REC_ID, [key], { timeoutMs: 20 }),
    ).rejects.toThrow(/timed out/i);
  });
});

describe('payload decoding for the player', () => {
  const enc = (t: string) => new TextEncoder().encode(t);

  it('plays a payload that is not valid UTF-8 but says it does not conform', () => {
    const bad = new Uint8Array([
      ...enc(CAST.split('\n')[0] ?? ''),
      0x0a,
      0xff,
      0x0a,
    ]);
    const cast = decodePayload(bad);
    expect(cast.problems[0]).toMatch(/not valid UTF-8/);
  });

  it('reports a byte-order mark', () => {
    const cast = decodePayload(
      new Uint8Array([0xef, 0xbb, 0xbf, ...enc(CAST)]),
    );
    expect(cast.problems).toEqual([
      'the payload starts with a byte-order mark',
    ]);
    expect(cast.events).toHaveLength(4);
  });
});
