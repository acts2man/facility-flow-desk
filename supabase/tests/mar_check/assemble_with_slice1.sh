#!/usr/bin/env bash
# Writes ONE rolled-back batch for a project where Slice 1 (PR-B) and the S1 rules table are not applied yet:
#   begin; Slice 1 core migration, S1 overseer_rules migration, part A, the S7 migration, part B.
# Part B always ends in RAISE EXCEPTION, so nothing persists. Run on live ONLY on the owner's "send now".
# The S1 migration is on another stream's branch; pass its file:  assemble_with_slice1.sh OUT.sql S1_OVERSEER_RULES.sql
set -euo pipefail
d="$(cd "$(dirname "$0")" && pwd)"; m="$d/../../migrations"
out="${1:?usage: assemble_with_slice1.sh OUT.sql S1_OVERSEER_RULES.sql}"; s1="${2:?usage: assemble_with_slice1.sh OUT.sql S1_OVERSEER_RULES.sql}"
{
  echo "begin;"
  cat "$m/20261203040000_overseer_portal_core.sql"; echo
  cat "$s1"; echo
  cat "$d/01a_before.sql" "$m/20261203181000_mar_check.sql" "$d/01b_proof.sql"
} > "$out"
echo "wrote $out"
