#!/usr/bin/env bash
# Prove the AI Developer GitHub handoff migration on a throwaway PostgreSQL cluster. Nothing touches the live database.
#   ./scripts/verify-ai-developer-github-sql.sh      (PostgreSQL refuses to run as root: use a normal user)
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
W="$REPO/supabase/tests/ai_developer_worker"; T="$REPO/supabase/tests/ai_developer_threads"; G="$REPO/supabase/tests/ai_developer_github"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55439}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -d t -q -f "$W/01_fixture.sql" >/dev/null
run -d t -q -f "$T/01_fixture.sql" >/dev/null
run -d t -q -f "$G/01_fixture.sql" >/dev/null
for m in "$REPO"/supabase/migrations/*_ai_developer_queue.sql "$REPO"/supabase/migrations/*_ai_developer_worker_queue.sql "$REPO"/supabase/migrations/*_ai_developer_worker_integration.sql "$REPO"/supabase/migrations/*_ai_developer_ticket_threads.sql "$REPO"/supabase/migrations/*_ai_developer_github_handoff.sql "$REPO"/supabase/migrations/*_ai_developer_direct_assignments.sql "$REPO"/supabase/migrations/*_ai_developer_github_comment_sync.sql "$REPO"/supabase/migrations/*_ai_developer_autonomous_cycle.sql "$REPO"/supabase/migrations/*_ai_developer_safe_release.sql "$REPO"/supabase/migrations/*_ai_developer_ticket_assessment.sql "$REPO"/supabase/migrations/*_ai_developer_auto_implement.sql "$REPO"/supabase/migrations/*_ai_developer_activity_followups.sql; do
  run -d t -q -f "$m" >/dev/null
done
# Supabase grants the service role every public table by default; the proofs read tables as that role.
run -d t -q -c "grant usage on schema public to service_role; grant all on all tables in schema public to service_role" >/dev/null
run -d t -f "$G/02_behaviour.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee "$WORK/out.txt"
# Stage D acceptance proofs. The assessment being validated is the committed file, passed in so the two cannot drift apart.
run -d t -v tkt="$(cat "$REPO/docs/agent/acceptance/tkt-01067-assessment.json")" -f "$G/03_acceptance.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee -a "$WORK/out.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }
run -d t -f "$G/04_activity_followups.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee -a "$WORK/out.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }

# The backfill, in a database of its own. Every proof above creates its records AFTER the migrations, so the migration's
# backfill loops over nothing and its body never runs - which is exactly the opposite of a production merge, where the
# five authoritative tables are already full. Here the history is inserted first and the activity migration applied on
# top of it, so the backfill really executes. A separate database keeps these extra rows out of the proofs above.
createdb -h "$WORK/run" -p "$PORT" -U postgres b
# The fixtures create anon / authenticated / service_role, which are cluster-wide and so already exist by now. Only the
# three fixture files tolerate an error for that reason; the migrations and the proofs below stay strict, and the proof's
# first assertions fail loudly if the schema did not in fact get built.
loose() { psql -h "$WORK/run" -p "$PORT" -U postgres -q "$@" >/dev/null 2>&1 || true; }
loose -d b -f "$W/01_fixture.sql"
loose -d b -f "$T/01_fixture.sql"
loose -d b -f "$G/01_fixture.sql"
for m in "$REPO"/supabase/migrations/*_ai_developer_queue.sql "$REPO"/supabase/migrations/*_ai_developer_worker_queue.sql "$REPO"/supabase/migrations/*_ai_developer_worker_integration.sql "$REPO"/supabase/migrations/*_ai_developer_ticket_threads.sql "$REPO"/supabase/migrations/*_ai_developer_github_handoff.sql "$REPO"/supabase/migrations/*_ai_developer_direct_assignments.sql "$REPO"/supabase/migrations/*_ai_developer_github_comment_sync.sql "$REPO"/supabase/migrations/*_ai_developer_autonomous_cycle.sql "$REPO"/supabase/migrations/*_ai_developer_safe_release.sql "$REPO"/supabase/migrations/*_ai_developer_ticket_assessment.sql "$REPO"/supabase/migrations/*_ai_developer_auto_implement.sql; do
  run -d b -q -f "$m" >/dev/null
done
run -d b -q -f "$G/05_prebackfill_history.sql" >/dev/null
run -d b -q -f "$REPO"/supabase/migrations/*_ai_developer_activity_followups.sql >/dev/null
run -d b -q -c "grant usage on schema public to service_role; grant all on all tables in schema public to service_role" >/dev/null
run -d b -f "$G/06_backfill_proof.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee -a "$WORK/out.txt"
# The refs fix + grant hardening, applied ON TOP of the backfilled history so its enriching UPDATE really runs.
run -d b -q -f "$REPO"/supabase/migrations/*_ai_developer_activity_refs_and_grants.sql >/dev/null
run -d b -f "$G/07_refs_and_grants.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee -a "$WORK/out.txt"
# Follow-up progress recording, on the database that already has the follow-up fixtures.
run -d b -q -f "$REPO"/supabase/migrations/*_ai_developer_followup_progress.sql >/dev/null
run -d b -f "$G/08_followup_progress.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee -a "$WORK/out.txt"
# Carrying an open follow-up through the autonomous cycle, applied on top of everything above: the thread-less follow-up
# that 08 created is still there, so adoption of a follow-up recorded BEFORE this migration is proven on a real one.
run -d b -q -f "$REPO"/supabase/migrations/*_ai_developer_followup_autonomous_cycle.sql >/dev/null
run -d b -f "$G/09_followup_autonomous_cycle.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee -a "$WORK/out.txt"
# Thread ownership: the administrator who recorded a follow-up owns its thread, with the old rule as the fallback.
run -d b -q -f "$REPO"/supabase/migrations/*_followup_thread_owner_is_recorder.sql >/dev/null
run -d b -f "$G/10_followup_thread_owner.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee -a "$WORK/out.txt"
# Reassessment follows the existing recovery schema and runs against the same synthetic history.
run -d b -q -f "$REPO/supabase/migrations/20261124131417_ai_dev_recover_assessments.sql" >/dev/null
run -d b -q -f "$REPO/supabase/migrations/20261124131750_ai_dev_assessment_fence_recovery.sql" >/dev/null
run -d b -q -f "$REPO/supabase/migrations/20261125061147_ai_developer_reassessment.sql" >/dev/null
run -d b -f "$G/11_reassessment.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee -a "$WORK/out.txt"
run -d b -q -f "$REPO/supabase/migrations/20261125192842_ai_developer_reassessment_admin_access.sql" >/dev/null
run -d b -f "$G/12_reassessment_admin_access.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee -a "$WORK/out.txt"
run -d b -q -f "$REPO"/supabase/migrations/20261126013000_ai_developer_bulk_reassessment.sql >/dev/null
run -d b -f "$G/13_bulk_reassessment.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee -a "$WORK/out.txt"
run -d b -f "$G/13_implementation_protocol_recovery.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee -a "$WORK/out.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }

[ "$(grep -c PASS "$WORK/out.txt")" -ge 260 ] || { echo "FAIL: fewer than 260 PASS lines"; exit 1; }
echo "ALL PROOFS PASSED"
