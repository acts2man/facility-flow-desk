#!/usr/bin/env bash
# Builds the ONE live batch: the migration text, then the proof. Prints the path; run it through execute_sql (it always ends in
# RAISE EXCEPTION, so nothing persists). Take the read-only row counts (see counts.sql) before and after and compare.
set -euo pipefail
D="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
M="$(ls "$D"/../../migrations/*_overseer_tuesday_ranking.sql | head -1)"
OUT="${1:-$D/live_batch.sql}"
{ echo "set local lock_timeout = '5s'; set local statement_timeout = '90s';"; cat "$M" "$D/01_live_rolled_back_proof.sql"; } > "$OUT"
echo "$OUT"
