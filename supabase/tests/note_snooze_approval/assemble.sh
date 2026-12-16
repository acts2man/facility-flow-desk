#!/usr/bin/env bash
# Prints one batch: the migration, then the checks. The checks always end in RAISE EXCEPTION, so running the batch
# on live (one execute_sql call) keeps nothing.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cat "$here/../../migrations/20261216010000_note_snooze_manager_approval.sql"
echo
cat "$here/02_checks.sql"
