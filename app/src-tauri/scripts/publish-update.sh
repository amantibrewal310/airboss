#!/bin/sh
# Tells installed apps about a published release: writes updates/latest.json on top of main as
# it is now, and pushes that one commit (SPEC-updates). The Release workflow runs it.
#
#   sh app/src-tauri/scripts/publish-update.sh <version> <the release's commit>
#
# Works in a temporary worktree, so the checkout it's run from doesn't move. It leaves the
# manifest alone when it already names this version, or a newer one.

set -eu

fail() { echo "publish-update: $*" >&2; exit 1; }

[ $# -eq 2 ] || fail "usage: publish-update.sh <version> <commit>"
version=$1
commit=$2
root=$(cd "$(dirname "$0")/../../.." && pwd)
cd "$root"

work=$(mktemp -d)
tree=$work/main
cleanup() {
  git worktree remove --force "$tree" >/dev/null 2>&1 || true
  rm -rf "$work"
}
trap cleanup EXIT

latest=refs/remotes/origin/main
fetch() { git fetch -q --tags origin "+refs/heads/main:$latest"; }
fetch
git worktree add -q --detach "$tree" "$latest"

# Several tries: main can move between the fetch and the push.
for _ in 1 2 3; do
  fetch
  git -C "$tree" reset -q --hard "$latest"
  current=$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).version)' \
    "$tree/updates/latest.json") || fail "can't read updates/latest.json on main"
  if [ "$current" = "$version" ]; then
    echo "Installed apps are already offered $version."
    exit 0
  fi
  # A published release that contains this one's commit came after it.
  if git merge-base --is-ancestor "$commit" "refs/tags/v$current^{commit}" 2>/dev/null; then
    echo "Installed apps are offered $current, which is newer than $version. Left alone."
    exit 0
  fi
  node "$tree/app/src-tauri/scripts/update-manifest.mjs" "$version"
  git -C "$tree" add updates/latest.json
  git -C "$tree" commit -qm "Publish $version to installed apps (updates/latest.json)"
  if git -C "$tree" push -q origin HEAD:main; then
    echo "Installed apps are now offered $version."
    exit 0
  fi
done
fail "couldn't push updates/latest.json to main"
