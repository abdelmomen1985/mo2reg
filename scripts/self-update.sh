#!/usr/bin/env bash
# mo2reg self-update: pull the latest main from GitHub, verify it, restart.
#
# Safety rules:
#   - Only fast-forward pulls; never merges, never overwrites local changes.
#   - If the working tree is dirty, or local commits exist, abort.
#   - The new code must pass `npm test` before the service restarts.
#     On failure, roll back to the previous commit and leave the
#     running service untouched.
#   - If nothing changed, do nothing (no restart).
#
# Usage: scripts/self-update.sh [service-name]   (default: mo2reg)
# Run it by hand, or let systemd/mo2reg-update.timer run it hourly.
set -euo pipefail

SERVICE="${1:-mo2reg}"
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
REPO_DIR="$(dirname "$SCRIPT_DIR")"
cd "$REPO_DIR"

log() { echo "[self-update] $*"; }

for cmd in git node npm; do
  if ! command -v "$cmd" >/dev/null 2>&1; then
    log "missing required command: $cmd"
    exit 1
  fi
done

if ! git rev-parse --git-dir >/dev/null 2>&1; then
  log "not a git checkout: $REPO_DIR"
  exit 1
fi

if [ -n "$(git status --porcelain)" ]; then
  log "working tree is dirty — refusing to update"
  exit 1
fi

OLD_HEAD="$(git rev-parse HEAD)"

if ! git fetch --quiet origin main; then
  log "git fetch failed (offline?)"
  exit 1
fi

NEW_HEAD="$(git rev-parse origin/main)"

if [ "$OLD_HEAD" = "$NEW_HEAD" ]; then
  log "already up to date at ${OLD_HEAD:0:7}"
  exit 0
fi

# origin/main must be a descendant of HEAD — otherwise the local copy
# has unpushed commits (or history was rewritten) and there is nothing
# to fast-forward to. Without this check, a behind origin would trigger
# a pointless pull + restart.
if ! git merge-base --is-ancestor HEAD origin/main; then
  log "local HEAD ${OLD_HEAD:0:7} is ahead of origin/main ${NEW_HEAD:0:7} — nothing to pull"
  exit 0
fi

log "updating ${OLD_HEAD:0:7} -> ${NEW_HEAD:0:7}"
if ! git pull --ff-only --quiet origin main; then
  log "fast-forward pull failed — local history diverged, aborting"
  exit 1
fi

if ! npm test >/dev/null 2>&1; then
  log "tests failed on the new code — rolling back to ${OLD_HEAD:0:7}"
  git reset --hard --quiet "$OLD_HEAD"
  exit 1
fi

if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet "$SERVICE"; then
  log "restarting $SERVICE"
  systemctl restart "$SERVICE"
else
  log "service $SERVICE is not running under systemd — new code is in place, restart it yourself"
fi

log "updated to ${NEW_HEAD:0:7}"
