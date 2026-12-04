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
S1_RULES_COMMIT="baa1ca6ab51c4605312805bf5a2b851a4f0ec93b"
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
OUT2="$({ echo 'begin;'; cat "$T/02_live_rolled_back_proof.sql"; echo 'rollback;'; } | run -q -f - 2>&1 || true)"
echo "$OUT2" | grep -m1 "SETUP:" || { echo "walkthrough visit: 02 did not stop with SETUP when no overseer exists"; exit 1; }

echo "→ the live-shaped proof (02) with one real-shaped overseer (4 homes) committed to the throwaway cluster"
run -q -v ON_ERROR_STOP=1 -f "$T/03_live_shape_fixture.sql" >/dev/null
OUT2="$({ echo 'begin;'; cat "$T/02_live_rolled_back_proof.sql"; echo 'rollback;'; } | run -q -f - 2>&1 || true)"
echo "$OUT2" | grep -v NOTICE | sed -e 's/^psql:[^ ]* ERROR:  //' -e 's/^ERROR:  //' | grep -E "^FAIL |^SKIP |^RESULT|^SETUP" || true
if echo "$OUT2" | grep -qE "^FAIL "; then echo "walkthrough visit (02): FAILED"; exit 1; fi
echo "$OUT2" | grep -qE "RESULT: [0-9]+ PASS, 0 FAIL" || { echo "walkthrough visit (02): no result line with 0 FAIL"; echo "$OUT2" | tail -15; exit 1; }

echo "→ the proof really rolled back: no visit rows survive"
LEFT="$(run -qAt -c 'select count(*) from public.walkthrough_visit')"
echo "   walkthrough_visit rows after the proof: $LEFT"
[ "$LEFT" = "0" ] || { echo "walkthrough visit: proof persisted data"; exit 1; }

echo "→ NBSP helpers: the frozen old escape form vs the migration's own chr(160) form, side by side (08)"
EQ_OUT="$(run -q -v ON_ERROR_STOP=1 -v new_schema=public -f "$T/08_nbsp_regex_equivalence.sql" 2>&1 || true)"
echo "$EQ_OUT" | grep -E "NAMED STRINGS|RANDOM STRINGS|EQUIVALENCE" | sed -e 's/^psql:[^ ]* //' -e 's/^NOTICE:  //' -e 's/^ERROR:  //'
if echo "$EQ_OUT" | grep -qE "DIFFERENT|EQUIVALENCE FAILED|ERROR"; then echo "walkthrough visit: the NBSP forms differ"; echo "$EQ_OUT" | grep -E "DIFFERENT|ERROR" | head -10; exit 1; fi
echo "$EQ_OUT" | grep -q "EQUIVALENCE: old and new forms gave equal output" || { echo "walkthrough visit: the NBSP equivalence test did not finish"; exit 1; }

echo "→ the rollback, run ONCE in one transaction on a fresh database; the catalog afterwards must equal the catalog before the migration"
ROLLBACK_FILE="$(ls "$REPO"/supabase/rollbacks/*_rollback_walkthrough_visit.sql | head -1)"
run -q -c 'create database rb_sim' >/dev/null
rb() { psql -h "$WORK/run" -p "$PORT" -U postgres -d rb_sim "$@"; }
rb -q -v ON_ERROR_STOP=1 -f "$T/00_local_fixture.sql" >/dev/null
rb -q -v ON_ERROR_STOP=1 -f "$CORE" >/dev/null
rb -q -v ON_ERROR_STOP=1 -f "$WORK/s1_rules.sql" >/dev/null
rb -q -v ON_ERROR_STOP=1 -v snap=snap_before -f "$T/07_rollback_snapshot.sql" >/dev/null
rb -q -v ON_ERROR_STOP=1 -f "$MIGRATION" >/dev/null
rb -q -v ON_ERROR_STOP=1 -v snap=snap_migrated -f "$T/07_rollback_snapshot.sql" >/dev/null
DIFF_SQL() { echo "select count(*) from ((select * from proof_snap.$1 except select * from proof_snap.$2) union all (select * from proof_snap.$2 except select * from proof_snap.$1)) d"; }
MIGRATED_DIFF="$(rb -qAt -c "$(DIFF_SQL snap_before snap_migrated)")"
echo "   control: snapshot rows that differ once the migration is applied: $MIGRATED_DIFF (must be above 0, or the comparison sees nothing)"
[ "$MIGRATED_DIFF" -gt 0 ] || { echo "rollback test: the snapshot did not see the migration"; exit 1; }
rb -q -v ON_ERROR_STOP=1 -1 -f "$ROLLBACK_FILE" >/dev/null || { echo "rollback test: the rollback file failed in one transaction"; exit 1; }
rb -q -v ON_ERROR_STOP=1 -v snap=snap_after -f "$T/07_rollback_snapshot.sql" >/dev/null
ROLLBACK_DIFF="$(rb -qAt -c "$(DIFF_SQL snap_before snap_after)")"
echo "   snapshot rows before: $(rb -qAt -c 'select count(*) from proof_snap.snap_before'), after the rollback: $(rb -qAt -c 'select count(*) from proof_snap.snap_after'), differing rows: $ROLLBACK_DIFF"
[ "$ROLLBACK_DIFF" = "0" ] || { echo "rollback test: the catalog after the rollback differs from the catalog before the migration"; rb -c "$(echo "(select 'only before' side, * from proof_snap.snap_before except select 'only before', * from proof_snap.snap_after) union all (select 'only after', * from proof_snap.snap_after except select 'only after', * from proof_snap.snap_before)")" | head -30; exit 1; }
echo "   the rollback applies a second time without error (every drop is if exists)"
rb -q -v ON_ERROR_STOP=1 -1 -f "$ROLLBACK_FILE" >/dev/null || { echo "rollback test: the second run failed"; exit 1; }

# Optional: the assembled LIVE batch, on a fresh database shaped like live (no overseer, no walkthrough object). It is sent the way the
# connector sends it: the whole text inside ONE transaction (-1), which the batch's planned final error must roll back.
#   GUARD_BUILD=/path/to/guard_build.py [LIVE_BATCH_OUT=/path/to/keep/the/batch.sql] ./scripts/verify-walkthrough-visit-sql.sh
if [ -n "${GUARD_BUILD:-}" ]; then
  echo "→ the assembled live batch on a fresh database shaped like live"
  run -q -c 'create database live_sim' >/dev/null
  sim() { psql -h "$WORK/run" -p "$PORT" -U postgres -d live_sim "$@"; }
  sim -q -v ON_ERROR_STOP=1 -f "$T/00_local_fixture.sql" >/dev/null
  sim -q -v ON_ERROR_STOP=1 -f "$CORE" >/dev/null   # Slice 1 is live now, so the simulated live database has it
  sim -q -v ON_ERROR_STOP=1 -f "$T/05_live_sim_seed.sql" >/dev/null
  BATCH="$WORK/live_batch.sql"
  bash "$T/assemble_live_batch.sh" "$BATCH" "$WORK/emit"
  [ -n "${LIVE_BATCH_OUT:-}" ] && cp "$BATCH" "$LIVE_BATCH_OUT"
  echo "   batch: $(wc -c < "$BATCH") bytes, sha256 $(sha256sum "$BATCH" | cut -d' ' -f1)"
  BEFORE="$(sim -qAt -c 'select (select count(*) from public.functional_assignment) || '"'"'/'"'"' || (select count(*) from public.user_facility_access) || '"'"'/'"'"' || (select count(*) from public.user_profile)')"
  T0=$(date +%s.%N)
  OUT3="$(sim -q -1 -f "$BATCH" 2>&1 || true)"
  T1=$(date +%s.%N)
  echo "   batch ran in $(echo "$T1 - $T0" | bc) s"
  echo "$OUT3" | grep -v NOTICE | sed -e 's/^psql:[^ ]* ERROR:  //' -e 's/^ERROR:  //' | grep -E "MATCH|MISMATCH|FUNCTION BODIES|^FAIL |^SKIP |RESULT|INTEGRITY|SETUP|FIXTURE|COMMIT BLOCKED" | cut -c1-200
  if echo "$OUT3" | grep -qE "^FAIL |MISMATCH|COMMIT BLOCKED|FIXTURE:|SETUP:"; then echo "live batch (simulated): FAILED"; exit 1; fi
  echo "$OUT3" | grep -qE "RESULT: [0-9]+ PASS, 0 FAIL" || { echo "live batch (simulated): no result line with 0 FAIL"; echo "$OUT3" | tail -20; exit 1; }
  AFTER="$(sim -qAt -c 'select (select count(*) from public.functional_assignment) || '"'"'/'"'"' || (select count(*) from public.user_facility_access) || '"'"'/'"'"' || (select count(*) from public.user_profile)')"
  GONE="$(sim -qAt -c "select (to_regclass('public.walkthrough') is not null and to_regclass('public.walkthrough_visit') is null and to_regclass('public.overseer_rule') is null and to_regnamespace('proof_t') is null)::text")"
  echo "   role rows / home rows / profiles before $BEFORE, after $AFTER; nothing of the batch left behind: $GONE"
  [ "$BEFORE" = "$AFTER" ] && [ "$GONE" = "true" ] || { echo "live batch (simulated): it did not roll back"; exit 1; }
fi
echo "walkthrough visit: all checks passed"
