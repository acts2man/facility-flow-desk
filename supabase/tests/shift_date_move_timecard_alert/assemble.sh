#!/usr/bin/env bash
# Prints one batch: the migration, then the checks. Run it on live in one call; it always rolls back.
here="$(cd "$(dirname "$0")" && pwd)"
cat "$here/../../migrations/20261215231500_shift_date_move_timecard_alert.sql" "$here/01_checks.sql"
