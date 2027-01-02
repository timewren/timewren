#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2025-present Mahope
# SPDX-License-Identifier: AGPL-3.0-only
# Publishes one automatic release from images that are already built and tested.
# Called by release.yml. Every step can run again: it finds what is done and
# continues, and never changes a tag or a version that exists.
#
#   1. push the images by digest (nobody sees them yet)
#   2. push the Git tag: from here the version is taken
#   3. X.Y.Z and vX.Y.Z, then X.Y and latest if this is the highest version
#   4. the GitHub release, which the installer and the update check read
#
# Environment: VERSION PREVIOUS BASE TREE (from auto.mjs decide), PULLS (json file),
# IMAGES (space separated), IMAGE_DIR (amd64.tar and arm64.tar, OCI archives),
# REMOTE (git remote, default origin). DRY_RUN=1 leaves out the GitHub release;
# point REMOTE and IMAGES at throwaway copies then.
set -euo pipefail
: "${VERSION:?}" "${PREVIOUS:?}" "${BASE:?}" "${TREE:?}" "${PULLS:?}" "${IMAGES:?}" "${IMAGE_DIR:?}"
REMOTE=${REMOTE:-origin}
read -ra skopeo_flags <<< "--retry-times 3 ${SKOPEO_FLAGS:-}"
here=$(cd "$(dirname "$0")" && pwd)
tag=v$VERSION
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
stop() { echo "::error::$*"; exit 1; }

[ "$(git cat-file -t "$TREE")" = tree ] || stop "The release tree is missing."

# The state may have changed since the decision: a maintainer can tag at any time.
git fetch -q --tags "$REMOTE"
newest=$(git tag --list 'v*' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | sort -V | tail -n 1)
if git rev-parse -q --verify "refs/tags/$tag" > /dev/null; then
  [ "$(git rev-parse "$tag^{tree}")" = "$TREE" ] || stop "$tag exists with other files."
  git log -1 --format=%B "$tag^{commit}" | grep -qx "Automatic-Release: $BASE" || stop "$tag was not made by this workflow."
  echo "$tag exists already, so this run finishes it."
elif [ "$newest" != "v$PREVIOUS" ]; then
  stop "$newest was tagged in the meantime. Run this workflow again."
fi

echo "1. Images by digest"
digests=()
for arch in amd64 arm64; do
  archive=$IMAGE_DIR/$arch.tar
  # The archive's own index: the image plus its provenance and SBOM.
  mkdir "$work/$arch"
  tar -xf "$archive" -C "$work/$arch"
  [ "$(jq '.manifests | length' "$work/$arch/index.json")" = 1 ] || stop "$arch.tar must hold one image."
  digest=$(jq -r '.manifests[0].digest' "$work/$arch/index.json")
  [[ $digest =~ ^sha256:[0-9a-f]{64}$ ]] || stop "$arch.tar has no digest."
  found=$(skopeo inspect --config "oci:$work/$arch" --override-os linux --override-arch "$arch" | jq -r '[.architecture, (.config.Env[] | select(startswith("APP_VERSION=")))] | join(" ")')
  [ "$found" = "$arch APP_VERSION=$VERSION-${TREE:0:7}" ] || stop "$arch.tar is another image: $found"
  for image in $IMAGES; do
    skopeo copy -q --all --preserve-digests "${skopeo_flags[@]}" "oci:$work/$arch" "docker://$image@$digest"
  done
  digests+=("$digest")
done

if ! git rev-parse -q --verify "refs/tags/$tag" > /dev/null; then
  echo "2. $tag"
  export GIT_AUTHOR_NAME="github-actions[bot]" GIT_AUTHOR_EMAIL="41898282+github-actions[bot]@users.noreply.github.com"
  export GIT_COMMITTER_NAME=$GIT_AUTHOR_NAME GIT_COMMITTER_EMAIL=$GIT_AUTHOR_EMAIL
  printf 'Release %s\n\nAutomatic-Release: %s\n' "$tag" "$BASE" > "$work/message"
  commit=$(git commit-tree "$TREE" -p "$BASE" -F "$work/message")
  git tag -a "$tag" -m "TimeWren $tag" "$commit"
  # Fails if somebody else took the name: the server never moves a tag without force.
  git push -q "$REMOTE" "refs/tags/$tag"
fi

echo "3. Image tags"
moving=$(git tag --list 'v*' | VERSION=$VERSION node "$here/moving-tags.mjs")
for image in $IMAGES; do
  refs=("${digests[@]/#/$image@}")
  for name in "$VERSION" "$tag"; do
    if docker buildx imagetools inspect "$image:$name" > "$work/inspect" 2>&1; then
      for digest in "${digests[@]}"; do
        docker buildx imagetools inspect --raw "$image:$name" > "$work/raw"
        # imagetools create flattens the per-platform indexes, so compare their manifests.
        docker buildx imagetools inspect --raw "$image@$digest" | jq -r '.manifests[].digest' > "$work/want"
        while IFS= read -r want; do
          grep -qF "$want" "$work/raw" || stop "$image:$name exists with another image."
        done < "$work/want"
      done
      echo "$image:$name exists already."
    elif grep -qiE 'not found|manifest unknown' "$work/inspect"; then
      docker buildx imagetools create -t "$image:$name" "${refs[@]}"
    else
      cat "$work/inspect"
      stop "Could not read $image:$name."
    fi
  done
  for name in $moving; do
    docker buildx imagetools create -t "$image:$name" "${refs[@]}"
  done
done

echo "4. GitHub release"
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
