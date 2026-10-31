#!/usr/bin/env bash
# Run the task-module migrations (Error Found / self-close, then acknowledge /
# reassignment / departments / insurance verification, then Error Found
# "made by", then the review outcome + type) and their behavioural proofs
# against a throwaway PostgreSQL cluster. Nothing here touches the live database.
#
#   ./scripts/verify-task-sql.sh
#
# Requires a local PostgreSQL 15+ (`initdb`, `pg_ctl`, `psql`). The cluster is
# created under a temporary directory and removed on exit.
set -euo pipefail

# Debian/Ubuntu keep the server binaries out of PATH.
for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55433}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" \
       -l "$WORK/data/log" start >/dev/null
sleep 2

run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }

echo "→ fixture (pre-migration task table, trigger and view)"
run -q -f "$REPO/supabase/tests/task_flow/01_fixture.sql" >/dev/null

for m in 20260908120000_task_error_found_and_self_close \
         20260908120100_operations_routing_token; do
  echo "→ $m"
  run -q -f "$REPO/supabase/migrations/$m.sql" >/dev/null
done

echo "→ behaviour"
run -v seed_path="$REPO/supabase/migrations/20260908120100_operations_routing_token.sql" \
    -f "$REPO/supabase/tests/task_flow/02_behaviour.sql" 2>&1 |
  grep -v '^INSERT\|^UPDATE\|^SET\|^DO\|^$'

# ── Additions: acknowledge / reassignment / departments / insurance ─────────
echo "→ fixture (routing seats, billing profiles, policies, alerts)"
run -q -f "$REPO/supabase/tests/task_flow/03_additions_fixture.sql" >/dev/null

for m in 20260909120001_task_ack_reassign_department \
         20260909120100_insurance_verification_tasks; do
  echo "→ $m"
  run -q -f "$REPO/supabase/migrations/$m.sql" >/dev/null
done

echo "→ behaviour (additions)"
run -f "$REPO/supabase/tests/task_flow/04_additions_behaviour.sql" 2>&1 |
  grep -v '^INSERT\|^UPDATE\|^SET\|^DO\|^$'

# ── Error Found: "Who made the error?" ─────────────────────────────────────
echo "→ 20260930184519_task_error_made_by"
run -q -f "$REPO/supabase/migrations/20260930184519_task_error_made_by.sql" >/dev/null

echo "→ behaviour (error made-by)"
run -f "$REPO/supabase/tests/task_flow/05_error_made_by_behaviour.sql" 2>&1 |
  grep -v '^INSERT\|^UPDATE\|^SET\|^DO\|^$'

# ── Error Found ("Possible correction"): review outcome + type ─────────────
echo "→ 20261031153915_task_error_review_outcome_and_type"
run -q -f "$REPO/supabase/migrations/20261031153915_task_error_review_outcome_and_type.sql" >/dev/null

echo "→ behaviour (error review outcome + type)"
run -f "$REPO/supabase/tests/task_flow/06_error_review_behaviour.sql" 2>&1 |
  grep -v '^INSERT\|^UPDATE\|^SET\|^DO\|^$'
