#!/usr/bin/env bash
# Prove the walkthrough_visit migration against a throwaway PostgreSQL cluster. Nothing here touches live.
#
#   ./scripts/verify-walkthrough-visit-sql.sh          # prints the full report
#
# Load order (every file is the REAL one, nothing re-typed):
#   fixture stand-ins -> Slice 1 core migration (repo) -> S1 rules migration (git show of S1_RULES_COMMIT, no committed copy)
#   -> reference md5 of every Slice 1 function body -> visit migration, applied twice -> proof.
# The proof ends in RAISE EXCEPTION on purpose; its text is the report.
set -euo pipefail

if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55461}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/visit"
# file names carry the stamps; this script never spells one (contract section 0), so it finds the files by their names
CORE="$(ls "$REPO"/supabase/migrations/*_overseer_portal_core.sql | head -1)"
MIGRATION="${MIGRATION_FILE:-$(ls "$REPO"/supabase/migrations/*_walkthrough_visit.sql | head -1)}"
# S1's rules migration is NOT committed on this branch: it is read from the commit that carries it.
S1_RULES_COMMIT="b723fa15a366e5869e7dff1b6523dda08b84dbca"
S1_RULES_PATH="$(git -c safe.directory="$REPO" -C "$REPO" ls-tree -r --name-only "$S1_RULES_COMMIT" supabase/migrations | grep "_overseer_rules\.sql$" | head -1)"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55461}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

git -c safe.directory="$REPO" -C "$REPO" show "$S1_RULES_COMMIT:$S1_RULES_PATH" > "$WORK/s1_rules.sql"
echo "→ S1 rules file: $S1_RULES_COMMIT:$S1_RULES_PATH  sha256 $(sha256sum "$WORK/s1_rules.sql" | cut -d' ' -f1)"

initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres "$@"; }

echo "→ fixture"
run -q -v ON_ERROR_STOP=1 -f "$T/00_local_fixture.sql" >/dev/null
echo "→ Slice 1 core migration (real file)"
run -q -v ON_ERROR_STOP=1 -f "$CORE" >/dev/null
echo "→ S1 rules migration (real file, from git)"
run -q -v ON_ERROR_STOP=1 -f "$WORK/s1_rules.sql" >/dev/null

echo "→ reference md5 of every Slice 1 function body (the proof asserts none changed)"
run -q -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
create schema proof_ref;
create table proof_ref.fn_md5 as
  select p.oid::regprocedure::text as sig, md5(p.prosrc) as body
  from pg_proc p join pg_namespace n on n.oid = p.pronamespace
  where n.nspname = 'public' and (p.proname like 'walkthrough\_%' or p.proname like 'overseer%');
SQL
echo "   $(run -qAt -c 'select count(*) from proof_ref.fn_md5') function bodies recorded"

echo "→ visit migration, applied twice (must re-run cleanly)"
run -q -v ON_ERROR_STOP=1 -f "$MIGRATION" >/dev/null
run -q -v ON_ERROR_STOP=1 -f "$MIGRATION" >/dev/null

echo "→ rolled-back proof"
OUT="$(run -q -f "${TEST_FILE:-$T/01_proof.sql}" 2>&1 || true)"
echo "$OUT" | sed -e 's/^psql:[^ ]* ERROR:  //' -e 's/^ERROR:  //'
if echo "$OUT" | grep -qE "^FAIL |FATAL:"; then echo "walkthrough visit: FAILED"; exit 1; fi
if ! echo "$OUT" | grep -qE "RESULT: [0-9]+ PASS, 0 FAIL"; then echo "walkthrough visit: no result line with 0 FAIL"; exit 1; fi

echo "→ the live-shaped proof (02), first with NO overseer (must stop with SETUP, checking nothing)"
OUT2="$(run -q -f "$T/02_live_rolled_back_proof.sql" 2>&1 || true)"
echo "$OUT2" | grep -m1 "SETUP:" || { echo "walkthrough visit: 02 did not stop with SETUP when no overseer exists"; exit 1; }

echo "→ the live-shaped proof (02) with one real-shaped overseer (4 homes) committed to the throwaway cluster"
run -q -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
insert into public.user_profile (id, email, role, is_active) values ('00000000-0000-0000-0000-0000000000e1', 'live-shape@proof.test', 'user', true);
insert into public.functional_assignment (user_email, assigned_role) values ('live-shape@proof.test', 'home_overseer');
insert into public.facility (id, name, home_number, facility_type, status)
  select ('00000000-0000-0000-0000-0000000002' || lpad(i::text, 2, '0'))::uuid, 'Live-shape home ' || i, (100 + i)::text, 'main', 'active' from generate_series(1, 4) i;
insert into public.user_facility_access (user_id, user_email, facility_id)
  select '00000000-0000-0000-0000-0000000000e1', 'live-shape@proof.test', ('00000000-0000-0000-0000-0000000002' || lpad(i::text, 2, '0'))::uuid from generate_series(1, 4) i;
SQL
OUT2="$(run -q -f "$T/02_live_rolled_back_proof.sql" 2>&1 || true)"
echo "$OUT2" | grep -v NOTICE | sed -e 's/^psql:[^ ]* ERROR:  //' -e 's/^ERROR:  //' | grep -E "^FAIL |^SKIP |^RESULT|^SETUP" || true
if echo "$OUT2" | grep -qE "^FAIL "; then echo "walkthrough visit (02): FAILED"; exit 1; fi
echo "$OUT2" | grep -qE "RESULT: [0-9]+ PASS, 0 FAIL" || { echo "walkthrough visit (02): no result line with 0 FAIL"; echo "$OUT2" | tail -15; exit 1; }

echo "→ the proof really rolled back: no visit rows survive"
LEFT="$(run -qAt -c 'select count(*) from public.walkthrough_visit')"
echo "   walkthrough_visit rows after the proof: $LEFT"
[ "$LEFT" = "0" ] || { echo "walkthrough visit: proof persisted data"; exit 1; }
echo "walkthrough visit: all checks passed"
