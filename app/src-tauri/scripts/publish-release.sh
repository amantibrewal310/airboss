#!/bin/sh
# Publishes a built release: the annotated tag v<version> and a GitHub release carrying the four
# files release-build.sh leaves (CONTRIBUTING.md, Releasing). The Release workflow runs it.
#
#   sh app/src-tauri/scripts/publish-release.sh <version> <folder with the four files>
#
# Tags HEAD. The release stays a draft until all four files are up, so install.sh never finds
# one without its download. Safe to run again after it stopped half-way.

set -eu

fail() { echo "publish-release: $*" >&2; exit 1; }

[ $# -eq 2 ] || fail "usage: publish-release.sh <version> <folder>"
version=$1
assets=$(cd "$2" && pwd) || fail "no folder $2"
root=$(cd "$(dirname "$0")/../../.." && pwd)
cd "$root"
tag=v$version
dmg=$assets/Airboss_${version}_aarch64.dmg
archive=$assets/Airboss_${version}_aarch64.app.tar.gz
for file in "$dmg" "$dmg.sha256" "$archive" "$archive.sig"; do
  [ -s "$file" ] || fail "missing $(basename "$file")"
done

notes=$(mktemp)
trap 'rm -f "$notes"' EXIT
node --input-type=module -e "
  import { readFileSync } from 'node:fs';
  import { changelogSection } from './app/src-tauri/scripts/update-manifest.mjs';
  console.log(changelogSection(readFileSync('CHANGELOG.md', 'utf8'), process.argv[1]));
" "$version" >"$notes" || fail "no release notes for $version"

head=$(git rev-parse HEAD)
remote=$(git ls-remote origin "refs/tags/$tag" "refs/tags/$tag^{}")
if [ -n "$remote" ]; then
  # An annotated tag lists its commit on the ^{} line, which comes last.
  tagged=$(printf '%s\n' "$remote" | tail -n 1 | cut -f 1)
  [ "$tagged" = "$head" ] || fail "$tag is already on another commit ($tagged); raise the version"
else
  git tag -f -a "$tag" -m "$version" "$head" >/dev/null
  git push -q origin "refs/tags/$tag"
fi

case $version in
  *-*) prerelease=true ;;
  *) prerelease=false ;;
esac
if ! gh release view "$tag" >/dev/null 2>&1; then
  gh release create "$tag" --draft --verify-tag --prerelease=$prerelease \
    --title "Airboss $version" --notes-file "$notes"
fi
gh release upload "$tag" "$dmg" "$dmg.sha256" "$archive" "$archive.sig" --clobber
gh release edit "$tag" --draft=false
echo "Published $tag."
