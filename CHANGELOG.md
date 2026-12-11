# Changelog

Notable changes to the SessionLayer Dashboard, by release. Versions follow
[Semantic Versioning](https://semver.org/); release tags are `vX.Y.Z`.

## 1.0.0 (unreleased)

1.0.0 is the first stable release of the Dashboard. It is a typed client of the
Control Plane's REST API, OpenAPI `1.0.0` from Contracts `v2.0.0`, and works
with a 1.0.0 Control Plane
([Compatibility and support](https://github.com/SessionLayer/Documentation/blob/main/docs/operations/compatibility.md)).
There is no upgrade from 0.0.x: install it with a new 1.0 deployment
([No upgrade from 0.0.x](https://github.com/SessionLayer/Documentation/blob/main/docs/known-limitations.md#no-upgrade-from-00x)).
What 1.0 does not do is listed in
[Known limitations](https://github.com/SessionLayer/Documentation/blob/main/docs/known-limitations.md).

### Summary

- **The 1.0 REST contract** (#27). The service-account form asks for neither a
  key reference nor a JWKS URI: a `private_key_jwt` credential is a public key.
- **Sign-in.** An ID token without the sign-in nonce is refused, and an ID
  token is required (#26). The OIDC configuration hints name the `SL_*`
  container variables (#28).
- **Recordings.** The Dashboard reads SLREC2 recordings and verifies them
  against the Control Plane's record (#32), checked against the Contracts
  conformance vectors (#34).
- **Certificate authorities.** The CA screen stages a rotation: it shows each
  kind's trusted set with how long each key has been trusted, and promotes,
  drains (with a typed confirmation to force) and abandons (#42). It follows
  the Control Plane's CA rules: a refused drain shows when it becomes allowed,
  only an expired CA can be edited or deleted, and abandoning needs `ca:rotate`
  (#48). `vault` is a signing backend, with its engine role checked as the
  Control Plane checks it (#49), and the user CA can be `external`, a CA the
  Control Plane trusts but never signs through, given as one ECDSA OpenSSH
  public-key line (#55).
- **Pins.** The pins list shows whether an admin or the Control Plane created
  each pin (#42).
- **Releases.** Releases go through a verified draft, and the chart is
  published to OCI (#25). The bundle is built twice in a digest-pinned Node
  image and must match, and the image serves the release bundle as built
  (#50). CI fails a chart whose rendered workload loses its pod hardening
  (#51). npm audit advisories are resolved (#24).

### Fixed in the release candidates

- **The deploy README and the chart's CI values** name the release they ship
  with, not `v0.0.2`, an image that no longer exists (1.0.0-rc.2, #58).
