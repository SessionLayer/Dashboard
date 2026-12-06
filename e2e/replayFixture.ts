// GENERATED fixture: an SLREC2 object sealed by the SLREC2 reference writer,
// the Control Plane record that anchors it, and the customer private key that
// opens it, for the CSP recording-replay e2e (e2e/csp.spec.ts). The key is a
// throwaway P-256 test key that protects nothing.
export const RECORDING_ID = '11111111-1111-1111-1111-111111111111';
export const SESSION_ID = '22222222-2222-2222-2222-222222222222';
export const SEALED_B64 =
  'U0xSRUMyAQAAABAA1jN/wcw9SOAO/gVHv6RPRjbq1Ckp9gajSAIHEpBTzs0AQQS47R/cWA2I1FbjavJzkvtTavM59Ear9oW3J6pWa2FvATkFAyxGSPdpaN3wJE8n5y1lRmyTI3n/WJvcMQL1VDjmADDt4/5a9giZI5GevRBu12gavSw2c5fXkD0JaTE7R+Jj5hNvTp3aS036re9LRvPvokIAAAAB4+dgX3LVtrmS7OE5/P6zw0zDJgsEzzuQ0EopdqIIwBB8fTB8fhcdIt+ud1lcF4x6BW2OW++FhXkUnlYg+XsM3qcbaFgiGdeTC0mQCywWoBs1RNTp9VRUFIq6GXIBtXqIoI1CkUaKkJUQd/7nbFdfNqAeKUPCEe9h+SIoDpCEvpZdDTjdmIrZEgm0tlhcKnKi8ysVGTRzojuv4PDGni+FYnFECpcoKG1//h7ltkV1lXFwUILkAsJqO3Gt5sAIpE7U+UFsHQNCslew1q8RDpcSNPHLKROZbF9zf5i7yWrBEXOCfaoKmR7QrvxYXRHRDAVp9a+WN+P7ad6HNTZcyREwPOZ1bRwwh3V5awP9Y/AmY2+eCxEH3zY1gt35YBQtS48x5ZB35xHbeAGhUASA38ws4z47UY97x85QsEIeUfOv8Aaxui/ikbAxOmEp6pe2ojSAwGqjJDVoOS7nV+OuMTuLO9hJNW2Lhd4kcLDSEktjZmAr47MsSPMdjB7Cv41u/dxbZkv3JZnSXK1gsVDNHyg+87FuRdbPZVHSmbugsGgeXFNQYeymFOdc49dX1/LIo37liK26rFoOdYb8aAxnw1UBh0BnUdWalCqTljygWWRHTDBnOGl80JLBgPct6D7J2P6vxrXKjAEAAABB1V+y0te93Dxb0yFR6LLF1BqP682XTEZP6Unllieleh2eRSfchfVnOOaTu/VoNI+IzvXJYxxZejCWeIaXqTLI9Qo=';
export const RECORD = {
  sizeBytes: 719,
  contentDigest:
    'sha256:9f457138322a0c2385b9500171e264f79ce8b435183e14f0d0b18d367101fff9',
  hashChainHead:
    'sha256:2119188f6be894d7796ea45dec23d00e348eff560ff0f65658c92f30b9f855e5',
  kid: 'd6337fc1cc3d48e00efe0547bfa44f4636ead42929f606a3480207129053cecd',
  containerFormat: 'slrec2',
  objectVersionId: 'v1',
} as const;
export const KEY_PEM =
  '-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBG0wawIBAQQgzEtE80r33FSLPLVs\nal+iKr5wlEQB4f1sQwO77EVRzPihRANCAARTuY818D7l3LGJNOv5kf4tPCkm9Y1+\ndqelAg6bcGMnMkpq/KTnO9UU4QIFURXEjg5tHmdiBy6bZGFQpb179wfD\n-----END PRIVATE KEY-----\n';
export const EXPECTED_OUTPUT = 'zz-e2e-decrypted-ok';
export const EXPECTED_MARKER = 'read /etc/hosts (312 bytes)';
