#!/usr/bin/env bash
# Builds the ONE batch to run against live: the migration text, then the proof DO block that always ends in RAISE EXCEPTION.
# Because the DO block raises, the whole batch (functions included) rolls back; nothing persists. Output: stdout.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cat "$here/../../migrations/20261207222000_walkthrough_repair_reassign_and_question.sql"
printf '\n'
cat "$here/01_rollback_test.sql"
