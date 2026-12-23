#!/usr/bin/env bash
# Adds tags to an image that is already in the registry, without pulling or
# rebuilding it. Run by ci.yml after the smoke test (docs/RELEASING.md).
#
#   scripts/release/publish-tags.sh <repository>@sha256:<digest> <tag>...
#
# Each tag is a full reference (ghcr.io/owner/name:1.2). Safe to run again.
set -euo pipefail

SOURCE=${1:?usage: publish-tags.sh <repository>@sha256:<digest> <tag>...}
shift
[[ $SOURCE =~ @sha256:[0-9a-f]{64}$ ]] || { echo "Not a digest: $SOURCE" >&2; exit 2; }
[ -n "${1:-}" ] || { echo "No tags for $SOURCE" >&2; exit 2; }

args=()
for tag in "$@"; do args+=(--tag "$tag"); done
# --prefer-index=false: a copy, so the tags point at the tested digest itself.
docker buildx imagetools create --prefer-index=false "${args[@]}" "$SOURCE"

for tag in "$@"; do
  digest=$(docker buildx imagetools inspect --format '{{.Manifest.Digest}}' "$tag")
  [ "$digest" = "${SOURCE##*@}" ] || { echo "$tag points at $digest, expected ${SOURCE##*@}" >&2; exit 1; }
  echo "$tag -> $digest"
done
