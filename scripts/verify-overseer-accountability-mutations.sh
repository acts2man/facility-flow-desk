#!/usr/bin/env bash
# Mutation check for the overseer accountability proof. Each mutation breaks ONE rule in a copy of the migration; the proof
# (scripts/verify-overseer-accountability-sql.sh) must FAIL for every one. The unmodified migration must pass.
# A mutation that does not change the file, or that the proof does not catch, fails this script.
#   ./scripts/verify-overseer-accountability-mutations.sh
set -uo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ORIG="$REPO/supabase/migrations/20261207034443_overseer_accountability_report.sql"
RUNNER="$REPO/scripts/verify-overseer-accountability-sql.sh"
DIR="$(mktemp -d)"; chmod 755 "$DIR"
trap 'rm -rf "$DIR"' EXIT

# name | python: old text | new text | occurrence (1-based; 0 = must be unique)
mutations() { python3 - "$ORIG" "$DIR" <<'PY'
import sys, json
orig, outdir = sys.argv[1], sys.argv[2]
src = open(orig).read()
HOME_EXPR = "coalesce(f.home_number, '') <> c_home"
M = [
 ("test login listed (exclusion removed)", "    and up.id <> '9951dc70-566d-4dca-af54-24f110540de3'::uuid          -- the pilot test login: never listed\n", "", 0),
 ("inactive overseers listed", "  where up.is_active\n    and up.id <>", "  where true\n    and up.id <>", 0),
 ("home 5 listed in walkthroughs", HOME_EXPR, "true", 1),
 ("home 5 listed in visits", HOME_EXPR, "true", 2),
 ("home 5 listed in tasks", HOME_EXPR, "true", 3),
 ("home 5 listed in extensions", "and coalesce(f.home_number, '') <> $3", "and $3 is not null", 0),
 ("Practice walkthroughs listed (walkthroughs)", "where not w.is_practice                                   -- Practice never appears", "where true", 0),
 ("Practice walkthroughs listed (visits)", "    where not w.is_practice\n      and (vi.over", "    where true\n      and (vi.over", 0),
 ("walkthrough late-start rule removed", "v_nt1 := case when v_week < public.overseer__week_start(v_late_start)", "v_nt1 := case when false and v_week < public.overseer__week_start(v_late_start)", 0),
 ("visit switch rule removed", "when not public.walkthrough_visit__enforce()", "when false", 0),
 ("visit live-since rule removed", "when v_live_since is not null and v_end < v_live_since", "when false", 0),
 ("extension table rule removed", "v_nt4 := case when to_regclass('public.task_extension_request') is null then", "v_nt4 := case when false then", 0),
 ("future-week rule removed", "if v_week > public.overseer__week_start(v_today) then", "if false then", 0),
 ("grid ignores not-tracked", "case when g.nt is not null then 'not_tracked' when", "case when false then 'not_tracked' when", 0),
 ("walkthrough rows shown while not tracked", "from s1 where v_nt1 is null", "from s1 where true", 0),
 ("visit rows shown while not tracked", "from s2 where v_nt2 is null", "from s2 where true", 0),
# ("task rows shown while not tracked") is an EQUIVALENT mutant: section 3 is only ever "not tracked" for a week that has not
# started, and no task can be late in a week that has not started (days_late is 0), so the filter can never hide a row.
# ("extension rows shown while not tracked") is also an EQUIVALENT mutant: v_ext is only read when v_nt4 is null, so it is empty
# whenever the section is not tracked.
 ("submit cap removed (review delay blamed on her)", "case when m.first_submitted_at is null then m.days_late", "case when true then m.days_late", 0),
 ("bucket edge 7 moved", "between 1 and 7 then", "between 1 and 6 then", 0),
 ("bucket edge 14 moved", "between 8 and 14 then", "between 8 and 13 then", 0),
 ("cancelled tasks counted", "and m.status <> 'cancelled'", "and true", 0),
 ("skipped arrival photo not flagged", "and (vi.over or vi.arrival_skipped or vi.departure_skipped)", "and (vi.over or vi.departure_skipped)", 0),
 ("submitted walkthroughs listed as drafts", "and w.status = 'draft'", "and true", 0),
 ("walkthrough week filter removed", "and w.week_start = v_week", "and true", 0),
 ("task week filter removed", "and m.due_date between v_week and v_end", "and m.due_date <= v_end", 0),
 ("gate widened to office_manager", "array['executive_director', 'app_manager'] /* exec_roles */", "array['executive_director', 'app_manager', 'office_manager'] /* exec_roles */", 0),
 ("gate ignores is_active", "      and up.is_active\n      and fa.assigned_role", "      and fa.assigned_role", 0),
 ("anon may execute the report", "revoke all on function public.overseer_accountability_report(date) from public, anon;", "revoke all on function public.overseer_accountability_report(date) from public;", 0),
 ("authenticated may execute the roster helper", "from public, anon, authenticated;", "from public, anon;", 0),
]
out = []
for i, (name, old, new, nth) in enumerate(M):
    n = src.count(old)
    if nth == 0:
        if n != 1: print(f"BAD\t{name}\tanchor found {n} times"); continue
        res = src.replace(old, new)
    else:
        if n < nth: print(f"BAD\t{name}\tanchor found {n} times, wanted #{nth}"); continue
        parts = src.split(old); res = old.join(parts[:nth]) + new + old.join(parts[nth:]) if False else None
        idx = -1
        for _ in range(nth): idx = src.index(old, idx + 1)
        res = src[:idx] + new + src[idx + len(old):]
    if res == src: print(f"BAD\t{name}\tmutation changed nothing"); continue
    p = f"{outdir}/m{i:02d}.sql"; open(p, "w").write(res)
    print(f"OK\t{name}\t{p}")
PY
}

echo "→ unmodified migration must pass"
if ! QUIET=1 MIGRATION_FILE="$ORIG" "$RUNNER" >"$DIR/base.out" 2>&1; then cat "$DIR/base.out"; echo "BASELINE FAILED"; exit 1; fi
tail -2 "$DIR/base.out"

caught=0; missed=0; bad=0
while IFS=$'\t' read -r status name file; do
  if [ "$status" = "BAD" ]; then echo "  BAD MUTATION  $name ($file)"; bad=$((bad+1)); continue; fi
  chmod 644 "$file"
  if QUIET=1 MIGRATION_FILE="$file" "$RUNNER" >"$DIR/out.txt" 2>&1; then
    echo "  NOT CAUGHT    $name"; missed=$((missed+1))
  else
    n="$(grep -c '^FAIL ' "$DIR/out.txt" || true)"
    echo "  caught        $name  ($n failing checks$( [ "$n" = 0 ] && echo ', stopped by an error' ))"; caught=$((caught+1))
  fi
done < <(mutations)

echo "→ unmodified migration must pass again"
QUIET=1 MIGRATION_FILE="$ORIG" "$RUNNER" 2>&1 | tail -1
echo "mutations: caught $caught, NOT caught $missed, bad $bad"
[ "$missed" = 0 ] && [ "$bad" = 0 ]
