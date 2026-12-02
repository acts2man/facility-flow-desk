#!/usr/bin/env bash
# Assembles the ONE rolled-back batch for the live proof (runs only on Troy's go). Usage: assemble_live.sh S1_MIGRATION.sql OUT.sql
# Order: S1 migration text (overseer_rule), the scorecard migration, live setup, test items, run file, report (always RAISE).
set -e
d="$(cd "$(dirname "$0")" && pwd)"
[ -n "$1" ] && [ -n "$2" ] || { echo "usage: $0 S1_MIGRATION.sql OUT.sql"; exit 1; }
cat "$1" "$d"/../../migrations/*_scorecard_core.sql "$d/02a_setup_live.sql" "$d/02b_items.sql" "$d/03_run.sql" "$d/99_report_live.sql" > "$2"
echo "wrote $2 ($(wc -l < "$2") lines)"
