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

check() {
  step "Tests"
  npm test
  step "Types"
  npx tsc -p tsconfig.json && echo "clean"
  step "What would be published"
  npm publish --dry-run 2>&1 | grep -E 'name:|version:|total files|package size'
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
