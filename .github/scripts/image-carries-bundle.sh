#!/usr/bin/env bash
# Fails unless an image serves the release bundle as it was built: every file of
# the tarball scripts/release-build.sh packed is in the image's
# /usr/share/nginx/html, byte for byte. Reads the image without running it, so a
# foreign platform's image needs no emulator.
#
#   image-carries-bundle.sh <dashboard-dist.tgz> <image> <amd64|arm64>
#
# Files the nginx base image ships there itself (its 50x.html) are listed, not
# refused.
set -euo pipefail
tarball=${1:?usage: image-carries-bundle.sh <dashboard-dist.tgz> <image> <amd64|arm64>}
image=${2:?usage: image-carries-bundle.sh <dashboard-dist.tgz> <image> <amd64|arm64>}
arch=${3:?usage: image-carries-bundle.sh <dashboard-dist.tgz> <image> <amd64|arm64>}

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
mkdir "$work/bundle" "$work/image"
tar -xzf "$tarball" -C "$work/bundle"
cid=$(docker create --platform "linux/$arch" "$image")
docker cp "$cid:/usr/share/nginx/html" - | tar -x -C "$work/image"
docker rm "$cid" >/dev/null

(cd "$work/bundle" && find . -type f | LC_ALL=C sort) >"$work/bundle.files"
(cd "$work/image/html" && find . -type f | LC_ALL=C sort) >"$work/image.files"
[ -s "$work/bundle.files" ] || { echo "::error::$tarball holds no files"; exit 1; }

while read -r f; do
	cmp -s "$work/bundle/$f" "$work/image/html/$f" ||
		{ echo "::error::linux/$arch: ${f#./} is missing from the image or differs from the release bundle"; exit 1; }
done <"$work/bundle.files"

extra=$(LC_ALL=C comm -13 "$work/bundle.files" "$work/image.files" | sed 's|^\./||' | tr '\n' ' ')
echo "linux/$arch: all $(wc -l <"$work/bundle.files") files of the release bundle, byte for byte${extra:+ (also in the image, from its base: $extra)}"
