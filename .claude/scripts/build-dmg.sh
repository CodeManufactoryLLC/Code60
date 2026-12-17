#!/usr/bin/env bash
# Builds the unsigned macOS DMG for this checkout and gives it a name no other build shares.
# Used by the /dmg slash command (.claude/commands/dmg.md).
#
#   bash .claude/scripts/build-dmg.sh [destination-directory]
#
# Name: Code60-<version>-<branch>-<commit>[-dirty]-<UTC time>-<arch>.dmg
#   The commit and the UTC second identify the build; "-dirty" marks uncommitted changes. If the
#   name is somehow taken in the destination, a counter (-2, -3, ...) is appended, and nothing is
#   ever overwritten.
#
# Builds do not share working state either:
#   - one build per checkout at a time (release/.dmg-build.lock), because the payload step writes
#     fixed paths under release/;
#   - a private TMPDIR, because scripts/package-desktop.mjs stages in a fixed directory under the
#     system temporary folder that every checkout on this computer would otherwise share;
#   - a private packaging output directory, moved into place only when the build succeeded.
set -euo pipefail

fail() {
  echo "dmg: $*" >&2
  exit 1
}
step() { echo "==> $*"; }

[ "$(uname -s)" = "Darwin" ] || fail "a DMG can only be built on macOS."
root="$(git rev-parse --show-toplevel)"
cd "$root"

destination="${1:-release/dmg}"
mkdir -p "$destination"
destination="$(cd "$destination" && pwd -P)"

# Identify the build before anything is generated.
version="$(node -p 'require("./package.json").version')"
commit="$(git rev-parse --short=8 HEAD)"
branch="$(git symbolic-ref --quiet --short HEAD || echo detached)"
slug="$(printf '%s' "$branch" | tr '[:upper:]' '[:lower:]' | sed -E 's/[^a-z0-9]+/-/g; s/^-+//; s/-+$//' | cut -c1-40 | sed -E 's/-+$//')"
dirty=""
[ -z "$(git status --porcelain)" ] || dirty="-dirty"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
arch="$(uname -m)"
base="Code60-${version}-${slug:-detached}-${commit}${dirty}-${stamp}-${arch}"

# One build per checkout. A lock left by a build that was killed is taken over.
mkdir -p release
lock="release/.dmg-build.lock"
if ! mkdir "$lock" 2>/dev/null; then
  owner="$(cat "$lock/pid" 2>/dev/null || true)"
  if [ -n "$owner" ] && kill -0 "$owner" 2>/dev/null; then
    fail "another DMG build (process $owner) is running in this checkout."
  fi
  rm -rf "$lock"
  mkdir "$lock" || fail "could not take the build lock at $lock."
fi
echo $$ >"$lock/pid"

work="$(mktemp -d "${TMPDIR:-/tmp}/code60-dmg.XXXXXXXX")"
work="$(cd "$work" && pwd -P)"
cleanup() {
  rm -rf "$work" "$root/$lock"
}
trap cleanup EXIT
mkdir "$work/tmp" "$work/out"

# Dependencies must be a real directory that matches the lockfile: the payload step reads them.
dependencies_current() {
  [ -d node_modules ] && [ ! -L node_modules ] && [ -f node_modules/.package-lock.json ] || return 1
  node -e '
    const wanted = require("./package-lock.json").packages;
    const have = require("./node_modules/.package-lock.json").packages;
    const names = Object.keys(wanted).filter((name) => /^node_modules\/(@[^/]+\/)?[^/]+$/.test(name));
    const stale = names.filter(
      (name) => !wanted[name].optional && have[name]?.version !== wanted[name].version,
    );
    process.exit(stale.length ? 1 : 0);
  '
}
if dependencies_current; then
  step "Dependencies match package-lock.json"
else
  step "Installing dependencies (npm ci)"
  [ ! -L node_modules ] || rm node_modules
  ONNXRUNTIME_NODE_INSTALL=skip npm ci
fi

step "Preparing models"
npm run prepare:models

step "Building the payload"
npm run package:payload

step "Packaging the DMG"
TMPDIR="$work/tmp" node scripts/package-desktop.mjs --formats dmg --output "$work/out"

built="$(find "$work/out" -maxdepth 1 -name '*.dmg' -print -quit)"
[ -n "$built" ] || fail "packaging finished without producing a DMG."

# Claim the name atomically (noclobber), then move the image over the claimed, empty file.
target="$destination/$base.dmg"
count=1
until (set -o noclobber && : >"$target") 2>/dev/null; do
  count=$((count + 1))
  target="$destination/$base-$count.dmg"
done
mv -f "$built" "$target"

size="$(du -h "$target" | cut -f1 | tr -d ' ')"
sum="$(shasum -a 256 "$target" | cut -d' ' -f1)"
url="$(node -e 'console.log(require("node:url").pathToFileURL(process.argv[1]).href)' "$target")"

echo
echo "DMG_PATH=$target"
echo "DMG_URL=$url"
echo "DMG_SIZE=$size"
echo "DMG_SHA256=$sum"
