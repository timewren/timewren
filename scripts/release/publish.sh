#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2025-present Mahope
# SPDX-License-Identifier: AGPL-3.0-only
# Publishes one automatic release from images that are already built and tested.
# Called by release.yml. It can run again after a failure in any step: it finds
# what is done and continues, and never changes a tag or a version that exists.
#
#   1. push the images to the first registry by digest (nobody sees them yet)
#   2. push the Git tag: from here the version is taken
#   3. X.Y.Z in the first registry, copied from there to the others
#   4. vX.Y.Z, then X.Y and latest if this is the highest version
#   5. the GitHub release, which the installer and the update check read
#
# Once X.Y.Z is out in a registry, that image is the version. A later run uses it
# and needs no build: the same files built again get another digest.
#
# Environment: VERSION PREVIOUS BASE TREE SKIPPED (from auto.mjs decide), PULLS (json
# file), IMAGES (space separated), IMAGE_DIR (amd64.tar and arm64.tar, OCI archives;
# not needed when X.Y.Z is out), REMOTE (git remote, default origin). DRY_RUN=1 leaves
# out the GitHub release; point REMOTE and IMAGES at throwaway copies then.
set -euo pipefail
: "${VERSION:?}" "${PREVIOUS:?}" "${BASE:?}" "${TREE:?}" "${PULLS:?}" "${IMAGES:?}"
REMOTE=${REMOTE:-origin}
read -ra images <<< "$IMAGES"
read -ra from_flags <<< "${SKOPEO_FROM_FLAGS:-}"
read -ra to_flags <<< "--retry-times 3 ${SKOPEO_TO_FLAGS:-}"
here=$(cd "$(dirname "$0")" && pwd)
tag=v$VERSION
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
stop() { echo "::error::$*"; exit 1; }
tagged() { git rev-parse -q --verify "refs/tags/$tag" > /dev/null; }

if [ "${DRY_RUN:-}" != 1 ]; then
  [[ $(git remote get-url "$REMOTE") =~ github\.com[:/]timewren/timewren(\.git)?$ ]] || stop "This publishes from timewren/timewren only."
fi
[ "$(git cat-file -t "$TREE")" = tree ] || stop "The release tree is missing."

# The state may have changed since the decision: a maintainer can tag at any time.
git fetch -q --tags "$REMOTE"
newest=$(git tag --list 'v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | { grep -vxF -f <(jq -r '.[]' <<< "${SKIPPED:-[]}") || true; } | sort -V | tail -n 1)
if tagged; then
  [ "$(git rev-parse "$tag^{tree}")" = "$TREE" ] || stop "$tag exists with other files."
  git log -1 --format=%B "$tag^{commit}" | grep -qx "Automatic-Release: $BASE" || stop "$tag was not made by this workflow."
  echo "$tag exists already, so this run finishes it."
elif [ "$newest" != "v$PREVIOUS" ]; then
  stop "$newest was tagged in the meantime. Run this workflow again."
fi

# The digest of image:name in `digest`, or empty when there is no such tag.
look_up() {
  digest=
  if skopeo inspect --raw "${from_flags[@]}" "docker://$1" > "$work/raw" 2> "$work/error"; then
    digest=sha256:$(sha256sum "$work/raw" | cut -d' ' -f1)
  elif ! grep -qiE 'manifest unknown|not found|name unknown' "$work/error"; then
    cat "$work/error"
    stop "Could not read $1."
  fi
}
# Each platform's image must say that it was built from this tree.
check_image() {
  local arch found
  for arch in "${@:2}"; do
    found=$(skopeo inspect --config "${from_flags[@]}" --override-os linux --override-arch "$arch" "$1" | jq -r '[.architecture, (.config.Env[] | select(startswith("APP_VERSION=")))] | join(" ")')
    [ "$found" = "$arch APP_VERSION=$VERSION-${TREE:0:7}" ] || stop "$1 is another image: $found"
  done
}

released=
for image in "${images[@]}"; do
  look_up "$image:$VERSION"
  [ -n "$digest" ] || continue
  [ -z "$released" ] || [ "${released#*@}" = "$digest" ] || stop "$image:$VERSION is another image than ${released%@*}:$VERSION."
  [ -n "$released" ] || released=$image@$digest
done

if [ -n "$released" ]; then
  tagged || stop "${released%@*}:$VERSION exists, but $tag does not."
  echo "1. ${released%@*}:$VERSION is out already and is used for the rest."
else
  echo "1. Images by digest"
  refs=()
  for arch in amd64 arm64; do
    # The archive's own index: the image plus its provenance and SBOM.
    mkdir "$work/$arch"
    tar -xf "${IMAGE_DIR:?}/$arch.tar" -C "$work/$arch"
    [ "$(jq '.manifests | length' "$work/$arch/index.json")" = 1 ] || stop "$arch.tar must hold one image."
    digest=$(jq -r '.manifests[0].digest' "$work/$arch/index.json")
    [[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || stop "$arch.tar has no digest."
    check_image "oci:$work/$arch" "$arch"
    skopeo copy -q --all --preserve-digests "${to_flags[@]}" "oci:$work/$arch" "docker://${images[0]}@$digest"
    refs+=("${images[0]}@$digest")
  done
fi

if ! tagged; then
  echo "2. $tag"
  export GIT_AUTHOR_NAME="github-actions[bot]" GIT_AUTHOR_EMAIL="41898282+github-actions[bot]@users.noreply.github.com"
  export GIT_COMMITTER_NAME=$GIT_AUTHOR_NAME GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL
  printf 'Release %s\n\nAutomatic-Release: %s\n' "$tag" "$BASE" > "$work/message"
  commit=$(git commit-tree "$TREE" -p "$BASE" -F "$work/message")
  git tag -a "$tag" -m "TimeWren $tag" "$commit"
  # Fails if somebody else took the name: the server never moves a tag without force.
  git push -q "$REMOTE" "refs/tags/$tag" || { git tag -d "$tag" > /dev/null; stop "$tag could not be pushed."; }
fi

echo "3. $VERSION in every registry"
if [ -z "$released" ]; then
  docker buildx imagetools create -t "${images[0]}:$VERSION" "${refs[@]}"
  look_up "${images[0]}:$VERSION"
  [ -n "$digest" ] || stop "${images[0]}:$VERSION is not there after it was made."
  released=${images[0]}@$digest
fi
check_image "docker://$released" amd64 arm64
for image in "${images[@]}"; do
  look_up "$image:$VERSION"
  if [ -z "$digest" ]; then
    skopeo copy -q --all --preserve-digests "${from_flags[@]/--tls-verify/--src-tls-verify}" "${to_flags[@]}" "docker://$released" "docker://$image:$VERSION"
  fi
done

echo "4. Other image tags"
moving=$(git tag --list 'v*' | VERSION=$VERSION node "$here/moving-tags.mjs")
for image in "${images[@]}"; do
  look_up "$image:$tag"
  if [ -z "$digest" ]; then
    docker buildx imagetools create -t "$image:$tag" "$image@${released#*@}"
  elif [ "$digest" != "${released#*@}" ]; then
    stop "$image:$tag exists with another image."
  fi
  for name in $moving; do
    docker buildx imagetools create -t "$image:$name" "$image@${released#*@}"
  done
done

echo "5. GitHub release"
node "$here/auto.mjs" notes --tree "$TREE" --version "$VERSION" --previous "$PREVIOUS" --pulls "$PULLS" > "$work/notes.md"
cat "$work/notes.md"
[ "${DRY_RUN:-}" != 1 ] || { echo "Dry run: no GitHub release."; exit 0; }
if gh release view "$tag" > /dev/null 2>&1; then
  echo "$tag has a release already."
else
  latest=false
  case " ${moving//$'\n'/ } " in *" latest "*) latest=true ;; esac
  gh release create "$tag" --verify-tag --title "$tag" --notes-file "$work/notes.md" --latest=$latest
fi
