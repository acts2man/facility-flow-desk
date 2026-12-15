#!/usr/bin/env bash
# Prints the one-batch LIVE proof to stdout (Part A + migration + export function + Part B + final RAISE). It connects to nothing.
# The sha256 of exactly what it prints goes to stderr: the second agent regenerates the batch from the repo and compares it.
#   bash supabase/tests/past_due_timesheet_tasks/assemble_live_proof.sh > /path/proof.sql
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../.." && pwd)"
t="$here/04_live_rollback_test.sql"
mig="$root/supabase/migrations/20261204017000_past_due_timesheet_tasks.sql"
exp="$here/03_export_for_screen_compare.sql"
mk=$(grep -n -- '^-- ==== MIGRATION GOES HERE' "$t" | head -1 | cut -d: -f1)
{
  sed -n "1,$((mk - 1))p" "$t"
  cat "$mig"
  grep -v '^select pg_temp.export_for_screen_compare' "$exp"
  sed -n "$((mk + 1)),\$p" "$t"
} | tee >(sha256sum | awk '{print "sha256 " $1}' >&2)
