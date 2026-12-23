#!/usr/bin/env bash
# Prints the one batch to run on live: the migration, then the proof (which always rolls back).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cat "$here/../../migrations/20261215163300_check_deposit_queue.sql"
echo
cat "$here/01_rolled_back_proof.sql"
