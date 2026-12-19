#!/usr/bin/env bash
# Host-side launcher for Environment 1. The caller supplies an EMPTY directory (this script deletes nothing).
# It fills it with a snapshot WITHOUT .git, then starts the container.
# Usage: run-analysis.sh <commit-ish> <empty-snapshot-dir> <prompt-file>
#   stdout = the agent's JSON result; nothing is written back to the repository or the host.
set -euo pipefail
COMMIT="${1:?commit}"; SNAP="${2:?empty snapshot dir}"; PROMPT_FILE="$(realpath "${3:?prompt file}")"
if [ ! -d "$SNAP" ] || [ -n "$(ls -A "$SNAP")" ]; then echo "snapshot dir must exist and be empty" >&2; exit 2; fi
git archive "$COMMIT" | tar -x -C "$SNAP"          # no .git: no remote URL, no history to push, nothing to authenticate with
REPO_SNAPSHOT="$(realpath "$SNAP")"
export REPO_SNAPSHOT PROMPT_FILE
exec docker compose -f "$(dirname "$0")/compose.yaml" run --rm --no-deps analysis
