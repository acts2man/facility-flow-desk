#!/usr/bin/env bash
# Assembles the rolled-back live batches for the S2 proof (runs only on Troy's "send now"; this script sends nothing).
# Usage: assemble_live.sh S1_RULES_MIGRATION.sql S3A_SCORECARD_CORE_MIGRATION.sql OUT_DIR
#   A = begin; Slice 1 core; S2 columns; S2 walkthrough seed; P21 hot water; proof; rollback
#   B = begin; Slice 1 core; S1 rules; S2 columns; S2 walkthrough seed; P21 hot water; S3a core; S2 scorecard seed; proof; rollback   (real merge order)
set -e
d="$(cd "$(dirname "$0")" && pwd)"; m="$d/../../migrations"; s1="$1"; s3="$2"; out="$3"
[ -f "$s1" ] && [ -f "$s3" ] && [ -n "$out" ] || { echo "usage: $0 S1.sql S3A.sql OUT_DIR"; exit 1; }
mkdir -p "$out"
# files are found by name, not by stamp (no stamp text may appear in an S2 file)
one() { set -- "$m"/*_"$1".sql; [ -f "$1" ] && [ -z "$2" ] || { echo "need exactly one *_$1.sql"; exit 1; }; echo "$1"; }
core="$(one overseer_portal_core)"; c1="$(one walkthrough_item_force_urgent)"
c2="$(one walkthrough_item_seed)"; p21="$(one walkthrough_p21_hot_water_urgent)"; set -- "$m"/*_scorecard_item_seed.sql; c3=""; [ -f "$1" ] && c3="$1"  # the scorecard seed ships in the scorecard core PR; optional here
proof="$d/02_seed_checks_rollback_test.sql"
{ echo "begin;"; cat "$core" "$c1" "$c2" "$p21" "$proof"; printf '\nrollback;\n'; } > "$out/batch_A.sql"
{ echo "begin;"; cat "$core" "$s1" "$c1" "$c2" "$p21" "$s3" ${c3:+"$c3"} "$proof"; printf '\nrollback;\n'; } > "$out/batch_B.sql"
for f in A B; do echo "batch_$f.sql $(wc -c < "$out/batch_$f.sql") bytes $(sha256sum "$out/batch_$f.sql" | cut -c1-64)"; done
