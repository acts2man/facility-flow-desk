#!/usr/bin/env bash
# Prove 20261212060000_walkthrough_photo_required_if_problem on a throwaway PostgreSQL cluster. Nothing here touches live.
#
#   bash supabase/tests/walkthrough_photo_rule/run_local_proof.sh
#
# What it does, in order:
#   1. builds the base (the REAL committed migrations, via the walkthrough pause/stop PR's build_base.sh) and then applies
#      every later committed migration that touches the walkthrough, so the function in the base IS the one on live;
#   2. asserts md5(prosrc) of public.walkthrough_submit equals live's (b2a232600c882c1702ebab2a41d1bfe5, read from the
#      live database on 2026-12-11) - so "before" is not a model of live, it is live's function;
#   3. runs the matrix on "before" (16 cases: the two settings the CHECK allows today);
#   4. applies the migration (twice, to prove a clean re-run) and runs the SAME matrix (24 cases);
#   5. fails unless the 16 shared cases are character-for-character identical and the 8 new ones match the owner's rule;
#   6. runs the behaviour proof (the requirement lifting, photos kept, the task still created, the CHECK failing closed);
#   7. applies the rollback and checks the function is byte-identical to live's again and the CHECK is back to two values;
#   8. checks the rollback REFUSES while a row still holds 'required_if_problem'.
set -euo pipefail
if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55473}" bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
M="$REPO/supabase/migrations"
MIG="${MIGRATION_FILE:-$M/20261212060000_walkthrough_photo_required_if_problem.sql}"
ROLLBACK="$REPO/supabase/rollbacks/20261212060000_rollback_walkthrough_photo_required_if_problem.sql"
LIVE_MD5=b2a232600c882c1702ebab2a41d1bfe5   # public.walkthrough_submit on live, read 2026-12-11
# shellcheck source=/dev/null
source "$REPO/supabase/tests/walkthrough_interruption/build_base.sh"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55473}"
trap 'wi_stop; rm -rf "$WORK"' EXIT
wi_start "$WORK" "$PORT"

echo "→ base: the real committed migrations"
WI_SKIP_1422=1 wi_build_base
for f in 20261204012000_walkthrough_maintenance_route \
         20261207002800_overseer_task_extension_requests \
         20261207043500_walkthrough_pause_stop \
         20261207222000_walkthrough_task_reassign_and_ask; do
  wi_psql base -q -f "$M/$f.sql" >/dev/null
done
wi_psql base -q -f "$HERE/00_fixture.sql" >/dev/null

md5_now() { wi_psql "$1" -t -A -c "select md5(prosrc) from pg_proc where pronamespace='public'::regnamespace and proname='walkthrough_submit';" | tr -d '[:space:]'; }
check_def() { wi_psql "$1" -t -A -c "select pg_get_constraintdef(oid) from pg_constraint where conname='walkthrough_item_photo_requirement_check';" | tr -d '\n'; }

got="$(md5_now base)"
[ "$got" = "$LIVE_MD5" ] || { echo "FAILED: the base function is not live's (md5 $got, expected $LIVE_MD5)" >&2; exit 1; }
echo "  walkthrough_submit md5 = $got  (identical to live)"
echo "  CHECK before: $(check_def base)"

echo "→ matrix on the function that is live TODAY"
wi_psql base -t -A -f "$HERE/01_matrix.sql" 2>/dev/null | grep -E '^(CASE|COUNT)\|' > "$WORK/before.txt"
echo "  $(grep -c '^CASE|' "$WORK/before.txt") cases"

echo "→ the migration"
wi_psql base -q -f "$MIG" >/dev/null
echo "→ the same migration a second time (a clean re-run)"
wi_psql base -q -f "$MIG" >/dev/null
echo "  CHECK after:  $(check_def base)"
check_def base | grep -q "required_if_problem" || { echo "FAILED: the CHECK does not allow the third value" >&2; exit 1; }

echo "→ the same matrix on the new function"
wi_psql base -t -A -f "$HERE/01_matrix.sql" 2>/dev/null | grep -E '^(CASE|COUNT)\|' > "$WORK/after.txt"
echo "  $(grep -c '^CASE|' "$WORK/after.txt") cases"

fail=0
say() { printf '%s\n' "$1"; case "$1" in FAIL*) fail=1;; esac; }

# (a) every case the old function could express must be character-for-character identical
grep -E '^CASE\|(optional|required)\|' "$WORK/before.txt" > "$WORK/b16.txt"
grep -E '^CASE\|(optional|required)\|' "$WORK/after.txt"  > "$WORK/a16.txt"
n_b="$(wc -l < "$WORK/b16.txt")"
[ "$n_b" = 16 ] && say "PASS|(a) the before run produced all 16 optional/required cases" || say "FAIL|(a) expected 16 before cases, got $n_b"
if diff -u "$WORK/b16.txt" "$WORK/a16.txt" > "$WORK/diff.txt"; then
  say "PASS|(a) 'optional' and 'required' give the SAME verdict and the SAME message for every status, with and without a photo ($n_b cases)"
else
  say "FAIL|(a) a verdict changed:"; cat "$WORK/diff.txt"
fi
# 'required' really does block everything but a photo (so (a) is not comparing two no-ops)
want_req="met nophoto BLOCKED|needs_attention nophoto BLOCKED|not_met nophoto BLOCKED|na nophoto ALLOWED"
for spec in "met|nophoto|BLOCKED" "needs_attention|nophoto|BLOCKED" "not_met|nophoto|BLOCKED" "na|nophoto|ALLOWED" \
            "met|photo|ALLOWED" "needs_attention|photo|ALLOWED" "not_met|photo|ALLOWED" "na|photo|ALLOWED"; do
  IFS='|' read -r st ph vd <<< "$spec"
  grep -q "^CASE|required|$st|$ph|$vd|" "$WORK/after.txt" && say "PASS|required + $st + $ph -> $vd" || say "FAIL|required + $st + $ph is not $vd"
done
# (b) the third value
for spec in "met|nophoto|ALLOWED" "na|nophoto|ALLOWED" "needs_attention|nophoto|BLOCKED" "not_met|nophoto|BLOCKED" \
            "met|photo|ALLOWED" "na|photo|ALLOWED" "needs_attention|photo|ALLOWED" "not_met|photo|ALLOWED"; do
  IFS='|' read -r st ph vd <<< "$spec"
  grep -q "^CASE|required_if_problem|$st|$ph|$vd|" "$WORK/after.txt" && say "PASS|(b) required_if_problem + $st + $ph -> $vd" || say "FAIL|(b) required_if_problem + $st + $ph is not $vd"
done
# (c) optional never blocks
if [ "$(grep -c '^CASE|optional|.*|BLOCKED|' "$WORK/after.txt" || true)" = 0 ]; then say "PASS|(c) 'optional' never blocks (8 cases)"; else say "FAIL|(c) an 'optional' case blocked"; fi
grep -q '^COUNT|24$' "$WORK/after.txt" && say "PASS|24 cases ran after the migration" || say "FAIL|the after run did not produce 24 cases"

echo "→ behaviour proof (lifting, photos kept, the task, the CHECK)"
wi_psql base -t -A -f "$HERE/02_lifts.sql" > "$WORK/lifts.raw" 2>&1 || true
sed -e 's/^psql:[^ ]* //' -e 's/^NOTICE:  //' "$WORK/lifts.raw" | grep -E '^(PASS|FAIL|SUMMARY)' > "$WORK/lifts.txt" || true
cat "$WORK/lifts.txt"
grep -qE '^SUMMARY: [0-9]+ pass, 0 fail' "$WORK/lifts.txt" || { say "FAIL|the behaviour proof reported a failure or printed nothing"; cat "$WORK/lifts.raw"; }
grep -q '^FAIL' "$WORK/lifts.txt" && fail=1 || true

echo "→ the rollback refuses while a row still holds the new value"
wi_psql base -q -c "insert into public.walkthrough_item (code, section, section_label, sort, label, category, photo_requirement, bucket) values ('ZR_keep','physical_plant','Physical plant',903,'Still set','safety','required_if_problem','other');" >/dev/null
if wi_psql base -q -f "$ROLLBACK" >/dev/null 2>"$WORK/rb.err"; then say "FAIL|the rollback ran while a row still held 'required_if_problem'"; else
  grep -q "Rollback refused" "$WORK/rb.err" && say "PASS|the rollback refuses while a row still holds 'required_if_problem'" || { say "FAIL|the rollback failed for the wrong reason"; cat "$WORK/rb.err"; }
fi
wi_psql base -q -c "delete from public.walkthrough_item where code = 'ZR_keep';" >/dev/null

echo "→ the rollback"
wi_psql base -q -f "$ROLLBACK" >/dev/null
got="$(md5_now base)"
[ "$got" = "$LIVE_MD5" ] && say "PASS|after the rollback the function is live's again, byte for byte" || say "FAIL|after the rollback md5 is $got, expected $LIVE_MD5"
check_def base | grep -q "required_if_problem" && say "FAIL|the rollback left the third value in the CHECK" || say "PASS|the rollback narrowed the CHECK back to two values"
wi_psql base -t -A -f "$HERE/01_matrix.sql" 2>/dev/null | grep -E '^CASE\|' > "$WORK/rb16.txt"
diff -q "$WORK/b16.txt" "$WORK/rb16.txt" >/dev/null && say "PASS|after the rollback the matrix is exactly what it was before the migration" || { say "FAIL|the rollback did not restore the behaviour"; diff -u "$WORK/b16.txt" "$WORK/rb16.txt" || true; }

echo
if [ "$fail" = 0 ]; then echo "ALL CHECKS PASSED"; else echo "THERE WERE FAILURES" >&2; exit 1; fi
