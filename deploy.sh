#!/usr/bin/env bash
#
# SVV Balaji — deploy from git to the live server.
#
#   ./deploy.sh                 pull, then rebuild + publish only what changed
#   ./deploy.sh --all           rebuild + publish every app, changed or not
#   ./deploy.sh --apps admin,customer
#   ./deploy.sh --no-pull       build what is already in the working tree
#   ./deploy.sh --dry-run       print the plan, change nothing
#   ./deploy.sh --rollback      restore the most recent backup of each web root
#
# Safe to re-run. Any failure rolls the web roots back to the backup taken at
# the start of the run. Read DEPLOY_NOTES at the bottom before editing.

set -euo pipefail

REPO_DIR="${REPO_DIR:-$HOME/app}"
BRANCH="${BRANCH:-main}"
WWW="${WWW:-/var/www}"
PM2_APP="${PM2_APP:-api}"
API_PORT="${API_PORT:-3000}"
SITE="${SITE:-https://deshitokari.org}"
KEEP_BACKUPS="${KEEP_BACKUPS:-5}"
LOG_DIR="${LOG_DIR:-$HOME/deploy-logs}"

# app -> expected asset prefix in dist/index.html.
# This is the check that catches the base-path bug that broke /admin/ and
# /field/ in December: a build with VITE_BASE_PATH unset emits "/assets/..."
# and nginx then serves the storefront's HTML for every chunk request.
FRONTENDS="customer admin field rider"
expected_prefix() {
  case "$1" in
    customer) echo "/assets/" ;;
    admin)    echo "/admin/assets/" ;;
    field)    echo "/field/assets/" ;;
    rider)    echo "/rider/assets/" ;;
    *) echo "" ;;
  esac
}

DO_PULL=1; FORCE_ALL=0; DRY_RUN=0; ROLLBACK=0; ONLY_APPS=""
while [ $# -gt 0 ]; do
  case "$1" in
    --all)      FORCE_ALL=1 ;;
    --no-pull)  DO_PULL=0 ;;
    --dry-run)  DRY_RUN=1 ;;
    --rollback) ROLLBACK=1 ;;
    --apps)     ONLY_APPS="$(echo "${2:-}" | tr ',' ' ')"; shift ;;
    -h|--help)  sed -n '2,14p' "$0"; exit 0 ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done

mkdir -p "$LOG_DIR"
STAMP="$(date +%F-%H%M%S)"
LOG="$LOG_DIR/deploy-$STAMP.log"
exec > >(tee -a "$LOG") 2>&1

say()  { printf '\n\033[1m==> %s\033[0m\n' "$*"; }
info() { printf '    %s\n' "$*"; }
die()  { printf '\n\033[31mFAILED: %s\033[0m\n' "$*" >&2; exit 1; }
run()  { if [ "$DRY_RUN" = 1 ]; then info "[dry-run] $*"; else eval "$@"; fi; }

cd "$REPO_DIR" || die "no repo at $REPO_DIR"

# ---------------------------------------------------------------- rollback ---
if [ "$ROLLBACK" = 1 ]; then
  say "Rolling back web roots"
  for a in $FRONTENDS; do
    latest="$(ls -1dt "$WWW/svv-balaji-$a".bak-* 2>/dev/null | head -1 || true)"
    [ -n "$latest" ] || { info "$a: no backup, skipped"; continue; }
    run "rm -rf '$WWW/svv-balaji-$a'/*"
    run "cp -a '$latest'/* '$WWW/svv-balaji-$a'/"
    info "$a <- $(basename "$latest")"
  done
  say "Rolled back. The API was not touched; 'pm2 restart $PM2_APP' if you need it."
  exit 0
fi

# ------------------------------------------------------------------- guards ---
command -v node >/dev/null || die "node not on PATH"
command -v npm  >/dev/null || die "npm not on PATH"
[ -n "$(git status --porcelain --untracked-files=no)" ] &&
  die "working tree has local modifications — commit, stash or revert them first"

OLD_HEAD="$(git rev-parse HEAD)"
info "repo     $REPO_DIR"
info "branch   $BRANCH"
info "HEAD     $(git log --oneline -1)"

# --------------------------------------------------------------------- pull ---
if [ "$DO_PULL" = 1 ]; then
  say "Pulling $BRANCH"
  git fetch origin "$BRANCH" --quiet
  # --ff-only refuses a rewritten history instead of starting a merge. This
  # repo has been force-pushed with malware twelve times; a half-finished
  # merge is how that payload landed in the working tree on 25 Nov.
  if ! git merge --ff-only "origin/$BRANCH" --quiet 2>/dev/null; then
    git merge --abort 2>/dev/null || true
    die "cannot fast-forward: origin/$BRANCH was rewritten (force-push?). Inspect
    'git log --oneline HEAD..origin/$BRANCH' and the diff BEFORE going further."
  fi
fi
NEW_HEAD="$(git rev-parse HEAD)"
[ "$OLD_HEAD" = "$NEW_HEAD" ] && info "already at $(git log --oneline -1)" \
                              || info "now at   $(git log --oneline -1)"

# If deploy.sh itself just changed, run the new one instead of this stale copy.
if [ "${DEPLOY_REEXEC:-0}" != 1 ] && [ "$OLD_HEAD" != "$NEW_HEAD" ] &&
   git diff --name-only "$OLD_HEAD" "$NEW_HEAD" | grep -qx "deploy.sh"; then
  say "deploy.sh changed in this pull — re-executing the new version"
  DEPLOY_REEXEC=1 exec bash "$REPO_DIR/deploy.sh" --no-pull \
    $([ "$FORCE_ALL" = 1 ] && echo --all) $([ "$DRY_RUN" = 1 ] && echo --dry-run)
fi

# -------------------------------------------------------- malware tripwire ---
# Indicators from the twelve force-push incidents. Cheap, and it has fired before.
say "Checking for known tamper indicators"
bad=0
for f in $(git ls-files | grep -E '(^|/)init$' || true); do
  echo "  !! loader file: $f"; bad=1
done
if git grep -n --quiet 'node init' -- '*package.json' 2>/dev/null; then
  git grep -n 'node init' -- '*package.json'; bad=1
fi
for f in $(git ls-files | grep -E '(^|/)utils/session\.py$' || true); do
  echo "  !! $f"; bad=1
done
[ "$bad" = 1 ] && die "tamper indicators present — do NOT deploy. See DEV_LOG.md."
info "clean"

# ----------------------------------------------------------- what to build ---
changed_paths=""
if [ "$OLD_HEAD" != "$NEW_HEAD" ]; then
  changed_paths="$(git diff --name-only "$OLD_HEAD" "$NEW_HEAD")"
fi
touched() { [ -n "$changed_paths" ] && echo "$changed_paths" | grep -q "^$1/"; }

BUILD_FRONTENDS=""; BUILD_BACKEND=0
if [ -n "$ONLY_APPS" ]; then
  for a in $ONLY_APPS; do
    [ "$a" = "backend" ] && BUILD_BACKEND=1 || BUILD_FRONTENDS="$BUILD_FRONTENDS $a"
  done
elif [ "$FORCE_ALL" = 1 ] || [ "$DO_PULL" = 0 ]; then
  BUILD_FRONTENDS="$FRONTENDS"; BUILD_BACKEND=1
else
  for a in $FRONTENDS; do
    touched "svv-balaji-$a" && BUILD_FRONTENDS="$BUILD_FRONTENDS $a"
  done
  touched "svv-balaji-backend" && BUILD_BACKEND=1
  # shared/ feeds every app
  if [ -n "$changed_paths" ] && echo "$changed_paths" | grep -q '^shared/'; then
    info "shared/ changed — rebuilding everything"
    BUILD_FRONTENDS="$FRONTENDS"; BUILD_BACKEND=1
  fi
fi
BUILD_FRONTENDS="$(echo "$BUILD_FRONTENDS" | xargs || true)"

say "Plan"
info "frontends: ${BUILD_FRONTENDS:-none}"
info "backend:   $([ "$BUILD_BACKEND" = 1 ] && echo yes || echo no)"
if [ -z "$BUILD_FRONTENDS" ] && [ "$BUILD_BACKEND" = 0 ]; then
  say "Nothing to deploy."; exit 0
fi

# --------------------------------------------------------------- backup/trap ---
BACKED_UP=""
restore_on_fail() {
  code=$?
  [ "$code" = 0 ] && exit 0
  [ -z "$BACKED_UP" ] && exit "$code"
  printf '\n\033[31m!! failed — restoring web roots\033[0m\n' >&2
  for a in $BACKED_UP; do
    rm -rf "$WWW/svv-balaji-$a"/* 2>/dev/null || true
    cp -a "$WWW/svv-balaji-$a.bak-$STAMP"/* "$WWW/svv-balaji-$a"/ 2>/dev/null || true
    echo "   restored $a" >&2
  done
  exit "$code"
}
trap restore_on_fail EXIT

# ------------------------------------------------------------------ backend ---
if [ "$BUILD_BACKEND" = 1 ]; then
  say "Backend"
  cd "$REPO_DIR/svv-balaji-backend"
  [ -f .env ] || die "svv-balaji-backend/.env missing (it is gitignored — never arrives via pull)"
  if echo "$changed_paths" | grep -q '^svv-balaji-backend/package-lock.json$' || [ ! -d node_modules ]; then
    info "dependencies changed — npm ci"; run "npm ci"
  else
    info "no dependency change — skipping npm ci"
  fi
  if echo "$changed_paths" | grep -q '^svv-balaji-backend/prisma/migrations/'; then
    info "new migrations — prisma migrate deploy"
    run "npx prisma migrate deploy"
  else
    info "no new migrations"
  fi
  run "npm run build"   # = prisma generate && nest build
  [ "$DRY_RUN" = 1 ] || [ -f dist/main.js ] || die "backend build produced no dist/main.js"
  run "pm2 restart '$PM2_APP' --update-env"
  if [ "$DRY_RUN" != 1 ]; then
    info "waiting for the API to answer on :$API_PORT"
    ok=0
    for _ in $(seq 1 30); do
      if curl -fsS -o /dev/null --max-time 3 "http://127.0.0.1:$API_PORT/api/docs"; then ok=1; break; fi
      sleep 2
    done
    [ "$ok" = 1 ] || die "API did not come up — 'pm2 logs $PM2_APP --lines 50'"
    info "API up"
  fi
  cd "$REPO_DIR"
fi

# ---------------------------------------------------------------- frontends ---
for a in $BUILD_FRONTENDS; do
  say "Frontend: $a"
  dir="$REPO_DIR/svv-balaji-$a"
  root="$WWW/svv-balaji-$a"
  [ -d "$dir" ] || die "no such app directory: $dir"
  [ -d "$root" ] || die "no web root: $root"
  [ -f "$dir/.env" ] || die "svv-balaji-$a/.env missing (gitignored; a build without it is broken)"

  cd "$dir"
  if echo "$changed_paths" | grep -q "^svv-balaji-$a/package-lock.json$" || [ ! -d node_modules ]; then
    info "dependencies changed — npm ci"; run "npm ci"
  else
    info "no dependency change — skipping npm ci"
  fi

  # Built one app at a time on purpose: this box has ~1.9 GB RAM and the
  # customer build alone peaks near 1 GB. Parallel builds OOM.
  run "npm run build"
  [ "$DRY_RUN" = 1 ] && continue
  [ -f dist/index.html ] || die "$a: build produced no dist/index.html"

  want="$(expected_prefix "$a")"
  if [ -n "$want" ] && ! grep -q "$want" dist/index.html; then
    die "$a: built assets are not under '$want' — VITE_BASE_PATH / vite base is wrong.
    Serving this would give a blank page (nginx returns index.html for each chunk).
    Got: $(grep -oE 'src=\"[^\"]*\.js\"' dist/index.html | head -1)"
  fi
  info "asset prefix OK ($want)"

  cp -a "$root" "$root.bak-$STAMP"
  BACKED_UP="$BACKED_UP $a"
  info "backup $root.bak-$STAMP"

  # nginx serves the CONTENTS of dist at this path, not a dist/ subdirectory.
  rm -rf "$root"/*
  cp -a dist/* "$root"/
  info "published $(find "$root" -type f | wc -l) files"
  cd "$REPO_DIR"
done

trap - EXIT

# ------------------------------------------------------------------- verify ---
if [ "$DRY_RUN" != 1 ] && [ -n "$BUILD_FRONTENDS" ]; then
  say "Verifying live"
  for a in $BUILD_FRONTENDS; do
    case "$a" in
      customer) url="$SITE/" ;;
      *)        url="$SITE/$a/" ;;
    esac
    html="$(curl -fsS --max-time 20 "$url" || true)"
    asset="$(echo "$html" | grep -oE 'src="[^"]*index-[^"]*\.js"' | head -1 |
             sed -E 's/^src="//; s/"$//')"
    if [ -z "$asset" ]; then
      echo "  ?? $a: could not read a bundle reference from $url"; continue
    fi
    read -r code ctype <<EOF
$(curl -s -o /dev/null -w '%{http_code} %{content_type}' --max-time 20 "$SITE$asset")
EOF
    # text/html here means nginx fell through to the SPA index — the blank-page bug.
    case "$code:$ctype" in
      200:*javascript*) printf '    OK   %-9s %s\n' "$a" "$asset" ;;
      *) echo "  !! $a: $asset -> HTTP $code $ctype (expected 200 application/javascript)" ;;
    esac
  done
fi

# ------------------------------------------------------------------- prune ---
for a in $FRONTENDS; do
  ls -1dt "$WWW/svv-balaji-$a".bak-* 2>/dev/null | tail -n +$((KEEP_BACKUPS + 1)) |
    while read -r old; do rm -rf "$old"; done
done

say "Done — $(git log --oneline -1)"
info "log:      $LOG"
info "rollback: $0 --rollback"

# DEPLOY_NOTES
# - Web roots hold the dist CONTENTS (/var/www/svv-balaji-admin/assets/...), not
#   a dist/ subdirectory. svv-balaji-customer/DEPLOY.md is wrong about this.
# - Every app's .env is gitignored and lives only on this server. A build
#   without it silently produces a broken bundle, so the script refuses.
# - svv-balaji-rider still has `base: env.VITE_BASE_PATH || '/'` in its
#   vite.config.ts, so it is correct ONLY because rider/.env sets
#   VITE_BASE_PATH=/rider/. Lose that file and rider breaks the way /admin/ did.
#   The durable fix is to default `base` to '/rider/' in vite.config.ts, as
#   admin and field now do. Until then, the asset-prefix assertion is the net.
# - pm2 here runs as ubuntu with pm2_home=/home/ubuntu/.pm2. Never use sudo
#   with pm2: it reads root's empty pm2_home and spawns a second daemon.
