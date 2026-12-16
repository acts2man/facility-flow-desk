#!/usr/bin/env bash
# Writes the single rolled-back batch: part A, the migration text, part B. Usage: assemble.sh OUT.sql
# Part B always ends in RAISE EXCEPTION, so running the batch on live persists nothing. Run it on live ONLY on the owner's "go".
set -euo pipefail
d="$(cd "$(dirname "$0")" && pwd)"; m="$d/../../migrations"
out="${1:-mar_check_rollback_batch.sql}"
cat "$d/01a_before.sql" "$m/20261203181000_mar_check.sql" "$d/01b_proof.sql" > "$out"
echo "wrote $out"
