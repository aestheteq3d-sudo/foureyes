#!/usr/bin/env bash
# Everything that is left, in one command. Checks first, then the two irreversible steps.
#   ./scripts/release.sh check                  run the checks only (safe, the default)
#   ./scripts/release.sh push <git-remote-url>  add the remote and push
#   ./scripts/release.sh publish                publish to npm
#   ./scripts/release.sh all <git-remote-url>   check, push, publish
set -euo pipefail
cd "$(dirname "$0")/.."
step() { printf '\n\033[1m%s\033[0m\n' "$*"; }
die()  { printf '\033[31m%s\033[0m\n' "$*" >&2; exit 1; }

# Pack the package, install it somewhere empty, and use it. The manifest saying a thing is
# there is not evidence that it survived packing: npm rewrites the manifest as it packs, and
# has silently deleted this package's bin entry before now.
smoke() {
  local tgz dir out
  tgz=$(npm pack --silent 2>/dev/null | tr -d '\r\n') || die "npm pack failed"
  [ -f "$tgz" ] || die "npm pack produced no tarball"
  dir=$(mktemp -d) || die "could not make a temporary directory"
  cp "$tgz" "$dir/" && rm -f "$tgz" || die "could not stage the tarball"
  if ! ( cd "$dir" && npm init -y >/dev/null 2>&1 && npm install "./$tgz" --silent >/dev/null 2>&1 ); then
    rm -rf "$dir"; die "the packed tarball does not install"
  fi
  # Check the shim npm actually wrote, not the bin field we hoped it would read.
  if [ ! -f "$dir/node_modules/.bin/foureyes" ]; then
    rm -rf "$dir"; die "the installed package has no foureyes command"
  fi
  out=$(cd "$dir" && node node_modules/foureyes/bin/foureyes.mjs --help 2>&1 | head -1)
  case "$out" in
    *foureyes*) ;;
    *) rm -rf "$dir"; die "the installed command did not run: $out" ;;
  esac
  # And the library entry point, through the exports map rather than a relative path.
  if ! ( cd "$dir" && node -e "import('foureyes').then(m => { if (typeof m.createGate !== 'function') { process.exit(1); } })" >/dev/null 2>&1 ); then
    rm -rf "$dir"; die "the installed package does not export createGate"
  fi
  rm -rf "$dir"
  echo "installs; 'foureyes' runs; createGate importable"
}

check() {
  step "Tests"
  npm test
  step "Types"
  npx tsc -p tsconfig.json && echo "clean"
  step "What would be published"
  # Keep the whole dry run. This used to be piped straight into grep for the summary lines,
  # which threw away npm's warnings along with everything else -- including the one saying it
  # had removed the bin entry. A warning nobody can see is not a warning.
  local dry
  dry=$(npm publish --dry-run 2>&1) || die "npm publish --dry-run failed"
  printf '%s\n' "$dry" | grep -E 'name:|version:|total files|package size'
  if printf '%s\n' "$dry" | grep -qiE 'auto-corrected|was invalid and removed|was cleaned'; then
    printf '\n'; printf '%s\n' "$dry" | grep -iE '^npm warn' >&2
    die "npm rewrote the manifest while packing; fix package.json so that it does not have to"
  fi
  step "The tarball, installed and used"
  smoke
  step "Working tree"
  # A git that cannot run must not read as "nothing to commit": take its exit status, not just its output.
  local dirty head
  dirty=$(git status --porcelain) || die "cannot read the working tree: git failed"
  [ -z "$dirty" ] || die "uncommitted changes; commit them first"
  head=$(git rev-parse --short HEAD) || die "cannot read HEAD: git failed"
  echo "clean at $head"
}

push() {
  local url="${1:-}"
  [ -n "$url" ] || die "usage: $0 push git@github.com:you/foureyes.git"
  git remote get-url origin >/dev/null 2>&1 || git remote add origin "$url"
  step "Pushing to $(git remote get-url origin)"
  git push -u origin "$(git branch --show-current)"
}

publish() {
  npm whoami >/dev/null 2>&1 || die "not logged in to npm: run 'npm login' first"
  local name version
  name=$(node -p "require('./package.json').name")
  version=$(node -p "require('./package.json').version")
  if npm view "$name@$version" version >/dev/null 2>&1; then
    die "$name@$version is already on npm; bump the version first"
  fi
  step "Publishing $name@$version as $(npm whoami)"
  printf 'This is permanent and public. Type the package name to go ahead: '
  read -r confirm
  [ "$confirm" = "$name" ] || die "stopped"
  npm publish
  step "Done"
  echo "https://www.npmjs.com/package/$name"
}

case "${1:-check}" in
  check)   check ;;
  push)    check; push "${2:-}" ;;
  publish) check; publish ;;
  all)     check; push "${2:-}"; publish ;;
  *)       die "usage: $0 [check|push <url>|publish|all <url>]" ;;
esac
