#!/usr/bin/env bash
# Prove 20261230190500_walkthrough_photos_food_monthly on a throwaway PostgreSQL cluster. Nothing here touches live.
#
#   bash supabase/tests/walkthrough_photos_food_monthly/run_local_proof.sh
#
#   1. builds the base (the REAL committed migrations, as the photo-rule proof does), applies the photo-rule migration, then
#      puts in the walkthrough_submit body of 20261218163500 and asserts md5(prosrc) = live's (391f64162164cfb978cde8ed53734af5,
#      read from live 2026-12-30), so "before" is the live function, not a model of it;
#   2. runs the photo matrix before (24 cases) and after (32 cases): the 24 old cases must be character-for-character the same,
#      and 'always' must block without a photo on every answer, N/A included;
#   3. applies the migration twice (a clean re-run);
#   4. behaviour: the front / back main photo, the new and edited items, LIC 603, the CHECK;
#   5. the monthly job: one filter task and one food / fire extinguisher task per home per month, nothing twice.
set -euo pipefail
if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55481}" bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
M="$REPO/supabase/migrations"
MIG="$M/20261230190500_walkthrough_photos_food_monthly.sql"
LIVE_MD5=391f64162164cfb978cde8ed53734af5
# shellcheck source=/dev/null
source "$REPO/supabase/tests/walkthrough_interruption/build_base.sh"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55481}"
trap 'wi_stop; rm -rf "$WORK"' EXIT
wi_start "$WORK" "$PORT"

echo "→ base: the real committed migrations"
WI_SKIP_1422=1 wi_build_base 2>/dev/null
for f in 20261204012000_walkthrough_maintenance_route 20261207002800_overseer_task_extension_requests \
         20261207043500_walkthrough_pause_stop 20261207222000_walkthrough_task_reassign_and_ask \
         20261212060000_walkthrough_photo_required_if_problem; do
  wi_psql base -q -f "$M/$f.sql" >/dev/null 2>&1
done
wi_extract 20261218163500_walkthrough_lic_forms_renew.sql public.walkthrough_submit
wi_psql base -q -v fixdir="$HERE" -f "$HERE/00_fixture.sql" >/dev/null

md5_now() { wi_psql base -t -A -c "select md5(prosrc) from pg_proc where pronamespace='public'::regnamespace and proname='walkthrough_submit';" | tr -d '[:space:]'; }
got="$(md5_now)"
[ "$got" = "$LIVE_MD5" ] || { echo "FAILED: the base function is not live's (md5 $got, expected $LIVE_MD5)" >&2; exit 1; }
echo "  walkthrough_submit md5 = $got  (identical to live)"

fail=0
say() { printf '%s\n' "$1"; case "$1" in FAIL*) fail=1;; esac; }

wi_psql base -t -A -f "$HERE/01_matrix.sql" > "$WORK/before.raw" 2>&1 || { cat "$WORK/before.raw"; exit 1; }; grep -E "^(CASE|COUNT)\|" "$WORK/before.raw" > "$WORK/before.txt" || true
echo "→ migration (twice)"
wi_psql base -q -f "$MIG" >/dev/null
wi_psql base -q -f "$MIG" >/dev/null
wi_psql base -t -A -f "$HERE/01_matrix.sql" 2>/dev/null | grep -E '^(CASE|COUNT)\|' > "$WORK/after.txt"

grep -q '^COUNT|24$' "$WORK/before.txt" && say "PASS|24 cases before" || say "FAIL|before count: $(grep COUNT "$WORK/before.txt")"
grep -q '^COUNT|32$' "$WORK/after.txt" && say "PASS|32 cases after" || say "FAIL|after count: $(grep COUNT "$WORK/after.txt")"
grep -v '^COUNT' "$WORK/before.txt" > "$WORK/b.txt"; grep -E '^CASE\|(optional|required|required_if_problem)\|' "$WORK/after.txt" > "$WORK/a.txt"
diff -u "$WORK/b.txt" "$WORK/a.txt" > "$WORK/d.txt" && say "PASS|the 24 old cases give the same verdict and message" || { say "FAIL|an old case changed"; cat "$WORK/d.txt"; }
for spec in met needs_attention not_met na; do
  grep -q "^CASE|always|$spec|nophoto|BLOCKED|Take the main photo" "$WORK/after.txt" && say "PASS|always + $spec + no photo -> BLOCKED" || say "FAIL|always + $spec + no photo"
  grep -q "^CASE|always|$spec|photo|ALLOWED|" "$WORK/after.txt" && say "PASS|always + $spec + photo -> ALLOWED" || say "FAIL|always + $spec + photo"
done

echo "→ behaviour"
wi_psql base -f "$HERE/02_behaviour.sql" 2>&1 | sed -n 's/.*NOTICE:  //p' | tee "$WORK/b2.txt"
grep -qE '^SUMMARY: [0-9]+ pass, 0 fail' "$WORK/b2.txt" || fail=1
echo "→ monthly job"
wi_psql base -f "$HERE/03_generator.sql" 2>&1 | sed -n -e 's/.*NOTICE:  //p' -e 's/.*ERROR:  /ERROR  /p' | tee "$WORK/b3.txt"
grep -qE '^SUMMARY: [0-9]+ pass, 0 fail' "$WORK/b3.txt" || fail=1

echo
if [ "$fail" = 0 ]; then echo "ALL CHECKS PASSED"; else echo "THERE WERE FAILURES" >&2; exit 1; fi
