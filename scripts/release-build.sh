#!/usr/bin/env bash
# Builds the release bundle inside the pinned build image.
#
#   scripts/release-build.sh <out-dir> [amd64|arm64]...
#
# Run from the repository root of the commit to build. Writes
# <out-dir>/dashboard-dist.tgz and <out-dir>/build-env.txt. Needs docker and
# git, and nothing else from the host. The bundle is the same on every
# platform; the platform arguments are accepted (and checked) only so that
# every SessionLayer component's release build is called the same way.
#
# The release workflow runs this, and so does anyone who rebuilds a release:
# the image digest below and the files of the tagged commit are the whole build
# environment, and the release's provenance attests that commit. The tarball is
# the release asset, and deploy/Dockerfile unpacks it into the container image
# as it is, so the image serves the bytes that were built here. The host
# contributes nothing that reaches them:
#
# - the image fixes Node and npm: the version .nvmrc names, which is also what
#   CI tests with, and the npm package.json's packageManager names;
# - the dependencies are package-lock.json's, which npm ci checks against the
#   lockfile's integrity hashes;
# - the working tree, without node_modules/, dist/ and .git/, is copied to
#   /build, the same path in every container, and .github/scripts/pack-dist.sh
#   packs dist/ with sorted entries, zeroed owners and SOURCE_DATE_EPOCH, the
#   commit's time, as every mtime.
#
# Each call is a fresh container with an empty npm cache, so calling this twice
# and comparing the digests is a real determinism check (CI and the release
# workflow do that).
set -euo pipefail

BUILD_IMAGE=node:22.23.1-trixie-slim@sha256:e6d9a389d34ff9678438af985c9913fbd1eb6ed36e80fea56644f4b4f6dd70ba

OUT=${1:?usage: scripts/release-build.sh <out-dir> [amd64|arm64]...}
shift
for arch in "$@"; do
	case "$arch" in
		amd64 | arm64) ;;
		*) echo "unsupported architecture: $arch (expected amd64 or arm64)" >&2; exit 2 ;;
	esac
done
[ -f package-lock.json ] && [ -f .nvmrc ] || { echo "run from the repository root" >&2; exit 2; }

# The image's Node and npm must be the ones the commit names, or the bundle
# would silently be built by a different toolchain than CI tests with.
NODE=$(tr -d '[:space:]' <.nvmrc)
NPM=$(sed -n 's/^ *"packageManager": *"npm@\([^"]*\)".*/\1/p' package.json)
[ -n "$NPM" ] || { echo "package.json names no npm in packageManager" >&2; exit 1; }
case "$BUILD_IMAGE" in
	"node:${NODE}-"*) ;;
	*) echo ".nvmrc names Node $NODE but BUILD_IMAGE is $BUILD_IMAGE" >&2; exit 1 ;;
esac

mkdir -p "$OUT"
OUT=$(cd "$OUT" && pwd)
SOURCE_DATE_EPOCH=$(git log -1 --format=%ct)

docker run --rm --platform linux/amd64 \
	-v "$PWD:/src:ro" -v "$OUT:/out" \
	-e SOURCE_DATE_EPOCH="$SOURCE_DATE_EPOCH" -e BUILD_IMAGE="$BUILD_IMAGE" \
	-e NODE="$NODE" -e NPM="$NPM" -e HOST_UID="$(id -u)" -e HOST_GID="$(id -g)" \
	"$BUILD_IMAGE" bash -euo pipefail -c '
		[ "$(node --version)" = "v$NODE" ] || { echo "the image has Node $(node --version), not v$NODE" >&2; exit 1; }
		[ "$(npm --version)" = "$NPM" ] || { echo "the image has npm $(npm --version), not $NPM" >&2; exit 1; }

		mkdir /build
		cp -a /src/. /build/
		rm -rf /build/node_modules /build/dist /build/.git
		cd /build

		npm ci --no-audit --no-fund --loglevel=error
		npm run --silent build >/dev/null
		.github/scripts/pack-dist.sh /out/dashboard-dist.tgz

		{
			echo "image: $BUILD_IMAGE"
			echo "SOURCE_DATE_EPOCH: $SOURCE_DATE_EPOCH"
			echo "node: $(node --version)"
			echo "npm: $(npm --version)"
			echo "tar: $(tar --version | head -1)"
			echo "gzip: $(gzip --version | head -1)"
			echo "files: $(tar -tzf /out/dashboard-dist.tgz | grep -vc "/$")"
			echo "sha256: $(sha256sum /out/dashboard-dist.tgz | cut -d" " -f1)"
		} >/out/build-env.txt
		chown "$HOST_UID:$HOST_GID" /out/dashboard-dist.tgz /out/build-env.txt
	'
cat "$OUT/build-env.txt"
