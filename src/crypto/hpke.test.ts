import { describe, expect, it } from 'vitest';

import { openFirst, setupBaseR } from './hpke';
import { toHex } from './slrec';

// The RFC 9180 test-vector entry for the SLREC2 suite: mode 0 (base),
// kem_id 16 DHKEM(P-256, HKDF-SHA256), kdf_id 1 HKDF-SHA256, aead_id 2
// AES-256-GCM. From the file RFC 9180 cites as [TestVectors],
// https://github.com/cfrg/draft-irtf-cfrg-hpke/blob/5f503c564da00b0687b3de75f1dfbdfc4079ad31/test-vectors.json
// (SHA-256 61fc662f01996cd06d713dacf5e133167bd309a1f329442d53f1e21a47b3ede6),
// the pin `contracts/recording/slrec-v2.md` Section 17 gives.
const RFC9180 = {
  info: '4f6465206f6e2061204772656369616e2055726e',
  skRm: '317f915db7bc629c48fe765587897e01e282d3e8445f79f27f65d031a88082b2',
  pkRm: '04abc7e49a4c6b3566d77d0304addc6ed0e98512ffccf505e6a8e3eb25c685136f853148544876de76c0f2ef99cdc3a05ccf5ded7860c7c021238f9e2073d2356c',
  enc: '04c06b4f6bebc7bb495cb797ab753f911aff80aefb86fd8b6fcc35525f3ab5f03e0b21bd31a86c6048af3cb2d98e0d3bf01da5cc4c39ff5370d331a4f1f7d5a4e0',
  sharedSecret:
    '48893fecd82f7c3456af6a42d8f56325d21e08c10fa81299986aaff54cde7b49',
  key: 'ee16802a936d5f544771131900ee6973d0551de9e852ece2ef34bf0d5f9e1d1d',
  baseNonce: '9bc50980832a7b4b58c40161',
  encryption0: {
    aad: '436f756e742d30',
    ct: '58c61a45059d0c5704560e9d88b564a8b63f1364b8d1fcb3c4c6ddc1d291742465e902cd216f8908da49f8f96f',
    pt: '4265617574792069732074727574682c20747275746820626561757479',
  },
};

function hex(s: string): Uint8Array {
  return Uint8Array.from(s.match(/../g) ?? [], (b) => parseInt(b, 16));
}

function b64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function recipientKey(): Promise<CryptoKey> {
  const pk = hex(RFC9180.pkRm);
  return crypto.subtle.importKey(
    'jwk',
    {
      kty: 'EC',
      crv: 'P-256',
      d: b64url(hex(RFC9180.skRm)),
      x: b64url(pk.subarray(1, 33)),
      y: b64url(pk.subarray(33, 65)),
    },
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits'],
  );
}

describe('HPKE base mode, DHKEM(P-256, HKDF-SHA256) / HKDF-SHA256 / AES-256-GCM', () => {
  it('reproduces the RFC 9180 shared secret, key and base nonce', async () => {
    const ctx = await setupBaseR(
      hex(RFC9180.enc),
      await recipientKey(),
      hex(RFC9180.pkRm),
      hex(RFC9180.info),
    );
    expect(toHex(ctx.sharedSecret)).toBe(RFC9180.sharedSecret);
    expect(toHex(ctx.key)).toBe(RFC9180.key);
    expect(toHex(ctx.baseNonce)).toBe(RFC9180.baseNonce);
  });

  it('opens encryptions[0] of the RFC 9180 entry', async () => {
    const ctx = await setupBaseR(
      hex(RFC9180.enc),
      await recipientKey(),
      hex(RFC9180.pkRm),
      hex(RFC9180.info),
    );
    const pt = await openFirst(
      ctx,
      hex(RFC9180.encryption0.aad),
      hex(RFC9180.encryption0.ct),
    );
    expect(toHex(pt)).toBe(RFC9180.encryption0.pt);
  });

  it('refuses a ciphertext opened under a different info', async () => {
    const ctx = await setupBaseR(
      hex(RFC9180.enc),
      await recipientKey(),
      hex(RFC9180.pkRm),
      hex(`${RFC9180.info}00`),
    );
    await expect(
      openFirst(ctx, hex(RFC9180.encryption0.aad), hex(RFC9180.encryption0.ct)),
    ).rejects.toThrow();
  });
});
