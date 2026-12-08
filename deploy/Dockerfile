# syntax=docker/dockerfile:1@sha256:572cebbc2b15e6f84c077742952674889cb63cd5e9b80abdffcbe587b6f19183
# SessionLayer Dashboard - production image: serve the release bundle behind
# nginx with the strict security headers a client-only bundle cannot set for
# itself. TLS is terminated by an upstream proxy, so this listens plain on 8080.
#
# The bundle is not built here. scripts/release-build.sh builds it inside its
# digest-pinned Node image and packs it into the release tarball, and this file
# unpacks that tarball as it is, so the image serves exactly the bytes that were
# built and checked there: a release's image carries the release asset itself,
# and the release workflow checks both platforms' images against it. Build it
# first, from the repo root:
#
#   scripts/release-build.sh dist
#   docker build -f deploy/Dockerfile -t sessionlayer/dashboard:dev .
#
# No endpoint is baked in. The image reads its Control Plane, identity provider
# and object-store endpoints from SL_* environment at container start, so one
# published image serves any deployment - see deploy/runtime-config.sh.
#
# Nothing runs for the target platform, so the arm64 image needs no emulation to
# build: the bundle is architecture-neutral, the template below is derived on the
# build platform, and everything else is a copy.

# Derive the nginx template from the reference header set instead of keeping a
# second copy of the policy - security-headers.conf stays the one place it is
# written, and deploy/headers.test.ts keeps guarding it. Both greps fail the
# build rather than let a moved placeholder ship a CSP whose connect-src is
# never substituted. The serve image's own shell does it, on the build platform.
FROM --platform=$BUILDPLATFORM nginxinc/nginx-unprivileged:1.31-alpine@sha256:334d92979f15aaecd5dd50af5105e1230e2bb70765d45b1e2f964e7c5eda81c3 AS template
COPY deploy/security-headers.conf /tmp/security-headers.conf
RUN grep -q '__CP_ORIGIN__ __OIDC_ORIGIN__ __OBJECT_STORE_ORIGIN__' /tmp/security-headers.conf \
 && sed 's|__CP_ORIGIN__ __OIDC_ORIGIN__ __OBJECT_STORE_ORIGIN__|${SL_CSP_CONNECT_SRC}|' \
      /tmp/security-headers.conf > /tmp/security-headers.conf.template \
 && grep -q '${SL_CSP_CONNECT_SRC}' /tmp/security-headers.conf.template

FROM nginxinc/nginx-unprivileged:1.31-alpine@sha256:334d92979f15aaecd5dd50af5105e1230e2bb70765d45b1e2f964e7c5eda81c3 AS serve

ARG VERSION=0.0.0-dev
ARG REVISION=unknown
LABEL org.opencontainers.image.title="SessionLayer Dashboard" \
      org.opencontainers.image.description="Admin dashboard for the SessionLayer Control Plane — a typed client of the OpenAPI contract." \
      org.opencontainers.image.source="https://github.com/SessionLayer/Dashboard" \
      org.opencontainers.image.licenses="GPL-3.0-only" \
      org.opencontainers.image.version="$VERSION" \
      org.opencontainers.image.revision="$REVISION"

# ADD unpacks a local tarball: the release asset's files, owners, modes and
# times, exactly as packed.
ADD dist/dashboard-dist.tgz /usr/share/nginx/html/
# Root's, as before. No --chmod: a COPY --chmod that has to create
# /etc/nginx/templates gives the directory the file's mode, which nginx's user
# cannot enter. The file is 0644 from the template stage's umask.
COPY --from=template --chown=0:0 /tmp/security-headers.conf.template /etc/nginx/templates/security-headers.conf.template
COPY deploy/nginx-container.conf /etc/nginx/conf.d/default.conf

# .envsh, not .sh: the nginx entrypoint sources these, so the SL_CSP_CONNECT_SRC
# this one derives reaches 20-envsubst-on-templates.sh, and a refusal here ends
# startup instead of leaving nginx to serve a console with no endpoints.
COPY --chmod=0755 deploy/runtime-config.sh /docker-entrypoint.d/05-sl-runtime-config.envsh

# Render onto the tmpfs. Writing back into /etc/nginx, as an entrypoint that
# patches the shipped config does, fails outright under readOnlyRootFilesystem.
ENV NGINX_ENVSUBST_OUTPUT_DIR=/tmp/nginx

VOLUME ["/tmp"]

EXPOSE 8080

# Numeric so Kubernetes runAsNonRoot can enforce it without an /etc/passwd lookup.
USER 101:101
