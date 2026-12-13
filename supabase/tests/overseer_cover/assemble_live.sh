#!/usr/bin/env bash
# Builds the ONE rolled-back live batch: scratch + preflight + baseline + MIGRATION TEXT + after-migration + cover + final raise.
# Usage: bash assemble_live.sh > batch.sql   (paste into one execute_sql call; it ends in SQLSTATE P0777 and rolls back)
set -euo pipefail
d="$(cd "$(dirname "$0")" && pwd)"
m="$d/../../migrations/20261212191000_overseer_cover.sql"
{
  echo "begin;"
  cat "$d/live/10_bootstrap.sql" "$d/live/20_preflight_and_seats.sql" "$d/live/30_baseline.sql"
  cat "$m"
  cat "$d/live/40_after_migration.sql" "$d/live/50_cover.sql" "$d/live/90_final.sql"
} 
