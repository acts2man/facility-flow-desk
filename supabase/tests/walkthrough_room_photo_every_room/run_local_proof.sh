#!/usr/bin/env bash
# Prove 20261230235700_walkthrough_room_photo_every_room on a throwaway PostgreSQL cluster. Nothing here touches live.
#
#   bash supabase/tests/walkthrough_room_photo_every_room/run_local_proof.sh
#
#   1. builds the base as the 20261230231500 proof does, applies 20261230190500 and 20261230231500, and asserts md5(prosrc) of
#      walkthrough_submit = live's (71f907b7460e8d66d423472fe6d332a6, read from live 2026-12-30), so "before" is the live function;
#   2. adds public.room / public.home_setup with live's column types if the base lacks them (00_tables.sql);
#   3. applies the new migration twice (a clean re-run);
#   4. behaviour (01_behaviour.sql): a room the home has is owed its photo even with nothing in it answered; rooms the home does
#      not have are not owed; Home Setup decides Living Room 2 and the caregiver room; practice walkthroughs count 4 bedrooms.
set -euo pipefail
if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55484}" bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
M="$REPO/supabase/migrations"
PREV="$M/20261230190500_walkthrough_photos_food_monthly.sql"
ROOMS="$M/20261230231500_walkthrough_whole_room_photos.sql"
MIG="$M/20261230235700_walkthrough_room_photo_every_room.sql"
LIVE_MD5=71f907b7460e8d66d423472fe6d332a6
PREV_FIX="$REPO/supabase/tests/walkthrough_photos_food_monthly"
# shellcheck source=/dev/null
source "$REPO/supabase/tests/walkthrough_interruption/build_base.sh"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55484}"
trap 'wi_stop; rm -rf "$WORK"' EXIT
wi_start "$WORK" "$PORT"

echo "→ base: the real committed migrations, then 20261230190500"
WI_SKIP_1422=1 wi_build_base 2>/dev/null
for f in 20261204012000_walkthrough_maintenance_route 20261207002800_overseer_task_extension_requests \
         20261207043500_walkthrough_pause_stop 20261207222000_walkthrough_task_reassign_and_ask \
         20261212060000_walkthrough_photo_required_if_problem; do
  wi_psql base -q -f "$M/$f.sql" >/dev/null 2>&1
done
wi_extract 20261218163500_walkthrough_lic_forms_renew.sql public.walkthrough_submit
wi_psql base -q -v fixdir="$PREV_FIX" -f "$PREV_FIX/00_fixture.sql" >/dev/null
wi_psql base -q -f "$PREV" >/dev/null
wi_psql base -q -f "$ROOMS" >/dev/null
wi_psql base -q -f "$HERE/00_tables.sql" >/dev/null

md5_now() { wi_psql base -t -A -c "select md5(prosrc) from pg_proc where pronamespace='public'::regnamespace and proname='walkthrough_submit';" | tr -d '[:space:]'; }
got="$(md5_now)"
[ "$got" = "$LIVE_MD5" ] || { echo "FAILED: the base function is not live's (md5 $got, expected $LIVE_MD5)" >&2; exit 1; }
echo "  walkthrough_submit md5 = $got  (identical to live)"

echo "→ migration (twice)"
wi_psql base -q -f "$MIG" >/dev/null
wi_psql base -q -f "$MIG" >/dev/null
echo "  new md5 = $(md5_now)"

echo "→ behaviour"
fail=0
wi_psql base -f "$HERE/01_behaviour.sql" 2>&1 | sed -n -e 's/.*NOTICE:  //p' -e 's/.*ERROR:  /ERROR  /p' | tee "$WORK/b.txt"
grep -qE '^SUMMARY: [0-9]+ pass, 0 fail' "$WORK/b.txt" || fail=1
echo
if [ "$fail" = 0 ]; then echo "ALL CHECKS PASSED"; else echo "THERE WERE FAILURES" >&2; exit 1; fi
