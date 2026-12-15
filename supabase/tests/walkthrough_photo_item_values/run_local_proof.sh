#!/usr/bin/env bash
# Prove 20261212060200_walkthrough_photo_item_values on a throwaway PostgreSQL cluster. Nothing here touches live.
#
#   bash supabase/tests/walkthrough_photo_item_values/run_local_proof.sh
#
# Order: base (the REAL committed migrations, including the real 64-row seed and the P21 hot-water migration)
#   -> checks "before" (64 items, every one optional - what live holds, read 2026-12-11)
#   -> 20261212060000 (the third setting; this migration needs it)
#   -> snapshot of all 64 rows, every column
#   -> this migration, TWICE (a clean re-run)
#   -> checks "after" (exactly 7 rows changed, the right 7, P14 and P19 still optional)
#   -> the snapshot again: exactly 7 rows differ and ONLY in photo_requirement
#   -> the rollback: back to 64 optional rows, byte-identical to the snapshot
#   -> the refusals: a renamed label, a missing code, and a missing third setting are each refused.
set -euo pipefail
if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55477}" bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
M="$REPO/supabase/migrations"
ABILITY="$M/20261212060000_walkthrough_photo_required_if_problem.sql"
MIG="${MIGRATION_FILE:-$M/20261212060200_walkthrough_photo_item_values.sql}"
ROLLBACK="$REPO/supabase/rollbacks/20261212060200_rollback_walkthrough_photo_item_values.sql"
# shellcheck source=/dev/null
source "$REPO/supabase/tests/walkthrough_interruption/build_base.sh"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55477}"
trap 'wi_stop; rm -rf "$WORK"' EXIT
wi_start "$WORK" "$PORT"

fail=0
say() { printf '%s\n' "$1"; case "$1" in FAIL*) fail=1;; esac; }
q() { wi_psql base -t -A -c "$1" | tr -d '\r'; }
snap() { wi_psql base -t -A -F '|' -c "select code, section, section_label, sort, label, category, ask_urgent, photo_requirement, find_it_first, per_resident, force_urgent, bucket, coalesce(looks_like,''), coalesce(check_text,''), coalesce(then_text,''), active from public.walkthrough_item order by code;"; }

echo "→ base: the real committed migrations, including the real 64-row seed"
WI_SKIP_1422=1 wi_build_base
for f in 20261204012000_walkthrough_maintenance_route 20261203162000_walkthrough_item_seed 20261207143000_walkthrough_p21_hot_water_urgent; do
  wi_psql base -q -f "$M/$f.sql" >/dev/null
done

echo "→ checks: before"
wi_psql base -t -A -v phase=before -f "$HERE/01_checks.sql" > "$WORK/before.out" 2>&1 || true
grep -E '^(PASS|FAIL|SUMMARY)' "$WORK/before.out" || true
grep -qE '^SUMMARY\(before\): [0-9]+ pass, 0 fail' "$WORK/before.out" || { say "FAIL|the before checks did not pass"; cat "$WORK/before.out"; }
grep -q '^FAIL' "$WORK/before.out" && fail=1 || true

echo "→ the third setting (20261212060000), which this migration needs"
wi_psql base -q -f "$ABILITY" >/dev/null
snap > "$WORK/before.snap"
say "PASS|snapshot of all $(wc -l < "$WORK/before.snap") items, every column, taken before the change"

echo "→ this migration"
wi_psql base -q -f "$MIG" >/dev/null
echo "→ the same migration a second time (a clean re-run)"
wi_psql base -q -f "$MIG" >/dev/null

echo "→ checks: after"
wi_psql base -t -A -v phase=after -f "$HERE/01_checks.sql" > "$WORK/after.out" 2>&1 || true
grep -E '^(PASS|FAIL|SUMMARY)' "$WORK/after.out" || true
grep -qE '^SUMMARY\(after\): [0-9]+ pass, 0 fail' "$WORK/after.out" || { say "FAIL|the after checks did not pass"; cat "$WORK/after.out"; }
grep -q '^FAIL' "$WORK/after.out" && fail=1 || true

echo "→ the snapshot: what actually moved"
snap > "$WORK/after.snap"
diff "$WORK/before.snap" "$WORK/after.snap" | grep -c '^>' > "$WORK/nchanged" || true
n="$(cat "$WORK/nchanged")"
[ "$n" = 7 ] && say "PASS|exactly 7 of the 64 rows differ from the snapshot" || say "FAIL|$n rows differ from the snapshot, expected 7"
# the ONLY column that moved: blank photo_requirement out of both snapshots and they must be identical
blank() { awk -F'|' 'BEGIN{OFS="|"} {$8="-"; print}' "$1"; }
if diff -q <(blank "$WORK/before.snap") <(blank "$WORK/after.snap") >/dev/null; then
  say "PASS|with photo_requirement blanked out the two snapshots are identical: no other column of any item moved"
else
  say "FAIL|something other than photo_requirement changed:"; diff -u <(blank "$WORK/before.snap") <(blank "$WORK/after.snap") || true
fi
diff "$WORK/before.snap" "$WORK/after.snap" | grep '^>' | cut -d'|' -f1,8 | sed 's/^> //' | sed 's/^/  changed: /' || true

echo "→ the rollback"
wi_psql base -q -f "$ROLLBACK" >/dev/null
snap > "$WORK/rb.snap"
diff -q "$WORK/before.snap" "$WORK/rb.snap" >/dev/null && say "PASS|after the rollback all 64 rows are byte-identical to the snapshot" || { say "FAIL|the rollback did not restore the rows"; diff -u "$WORK/before.snap" "$WORK/rb.snap" || true; }
[ "$(q "select count(*) from public.walkthrough_item where photo_requirement <> 'optional';")" = 0 ] && say "PASS|after the rollback no item is non-optional" || say "FAIL|the rollback left a non-optional item"

echo "→ the refusals"
# a renamed label
wi_psql base -q -c "update public.walkthrough_item set label = 'Renamed by somebody' where code = 'P33';" >/dev/null
if wi_psql base -q -f "$MIG" >/dev/null 2>"$WORK/e1"; then say "FAIL|a renamed label did not stop the migration"; else
  grep -q 'P33: the label is now "Renamed by somebody"' "$WORK/e1" && say "PASS|a renamed label stops the migration and the message names the item" || { say "FAIL|refused for the wrong reason"; cat "$WORK/e1"; }
fi
[ "$(q "select count(*) from public.walkthrough_item where photo_requirement <> 'optional';")" = 0 ] && say "PASS|the refused run wrote nothing" || say "FAIL|the refused run left a changed row"
wi_psql base -q -c "update public.walkthrough_item set label = 'Smoke detectors are functioning properly (check)' where code = 'P33';" >/dev/null
# a missing code
wi_psql base -q -c "delete from public.walkthrough_item where code = 'P39';" >/dev/null
if wi_psql base -q -f "$MIG" >/dev/null 2>"$WORK/e2"; then say "FAIL|a missing code did not stop the migration"; else
  grep -q 'P39: no such item' "$WORK/e2" && say "PASS|a missing code stops the migration and the message names it" || { say "FAIL|refused for the wrong reason"; cat "$WORK/e2"; }
fi
[ "$(q "select count(*) from public.walkthrough_item where photo_requirement <> 'optional';")" = 0 ] && say "PASS|that refused run wrote nothing either" || say "FAIL|that refused run left a changed row"

echo "→ without the third setting it cannot run at all (merge order)"
wi_psql base -q -c "drop database if exists order_check;" >/dev/null 2>&1 || true
psql -h "$WORK/run" -p "$PORT" -U postgres -d postgres -q -c 'create database order_check template base' >/dev/null
wi_psql order_check -q -f "$REPO/supabase/rollbacks/20261212060000_rollback_walkthrough_photo_required_if_problem.sql" >/dev/null
wi_psql order_check -q -c "insert into public.walkthrough_item (code, section, section_label, sort, label, category, bucket) values ('P39','physical_plant','Physical plant',139,'Has the landscaper been onsite within the last week?','maintenance','other');" >/dev/null
if wi_psql order_check -q -f "$MIG" >/dev/null 2>"$WORK/e3"; then say "FAIL|it ran without the third setting in the CHECK"; else
  grep -qE 'walkthrough_item_photo_requirement_check|check constraint' "$WORK/e3" && say "PASS|without 20261212060000 the CHECK refuses it, so the merge order cannot be got wrong silently" || { say "FAIL|refused for the wrong reason"; cat "$WORK/e3"; }
fi

echo
if [ "$fail" = 0 ]; then echo "ALL CHECKS PASSED"; else echo "THERE WERE FAILURES" >&2; exit 1; fi
