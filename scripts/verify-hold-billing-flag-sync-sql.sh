#!/usr/bin/env bash
# Prove 20261218130500_hold_billing_flag_sync on a throwaway PostgreSQL cluster. Nothing touches the live database.
#   runuser -u postgres -- bash scripts/verify-hold-billing-flag-sync-sql.sh   (PostgreSQL refuses to run as root)
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
T="$REPO/supabase/tests/hold_billing_flag_sync"
MIG="$REPO/supabase/migrations/20261218130500_hold_billing_flag_sync.sql"
RB="$REPO/supabase/rollbacks/20261218130500_rollback_hold_billing_flag_sync.sql"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55531}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -X "$@"; }
check() { run -d "$1" -tA -c "$2"; }
out="$WORK/out.txt"; : > "$out"
say() { if [ "$1" = "$2" ]; then echo "PASS: $3 ($1)"; else echo "FAIL: $3 (got $1, want $2)"; fi | tee -a "$out"; }
trg="create trigger trg_hold_event_sync_billing_flags after insert or update of status, resident_id or delete on public.resident_hold_event for each row execute function public.sync_billing_flags_from_hold_event();"
flag="select count(*) from public.resident_billing_flag where resident_id = '00000000-0000-0000-0000-00000000000"

# BEFORE: the live bodies (the rollback file restores them) - the overseer's hold sets no flag.
createdb -h "$WORK/run" -p "$PORT" -U postgres before
run -d before -q -f "$T/00_fixture.sql" >/dev/null
run -d before -q -f "$RB" >/dev/null 2>&1
run -d before -q -c "$trg" >/dev/null
run -d before -q -f "$T/02_overseer_hold.sql" >/dev/null 2>&1
say "$(check before "${flag}1'")" 0 "before: overseer-recorded hold leaves no flag (the bug)"
say "$(check before "${flag}2'")" 1 "before: manager-recorded hold sets the flag"

# AFTER: the migration.
createdb -h "$WORK/run" -p "$PORT" -U postgres after
run -d after -q -f "$T/00_fixture.sql" >/dev/null
run -d after -q -f "$RB" >/dev/null 2>&1
run -d after -q -c "$trg" >/dev/null
run -d after -q -f "$MIG" >/dev/null 2>&1
say "$(check after "${flag}3'")" 1 "after: back-fill adds the flag for the existing active hold"
run -d after -q -f "$T/02_overseer_hold.sql" >/dev/null 2>&1
say "$(check after "${flag}1'")" 1 "after: overseer-recorded hold sets the flag"
say "$(check after "${flag}2'")" 1 "after: manager-recorded hold sets the flag"
run -d after -q -c "update public.resident_hold_event set status='ended' where resident_id='00000000-0000-0000-0000-000000000001'" >/dev/null
say "$(check after "${flag}1'")" 0 "after: ending the hold removes the flag"
# Guard unchanged on the public function.
say "$(run -d after -tA -c "set role authenticated; select set_config('test.uid','00000000-0000-0000-0000-0000000000b2',false); select public.sync_resident_billing_flags('00000000-0000-0000-0000-000000000002');" 2>&1 | grep -c 'not authorized')" 1 "after: overseer calling sync_resident_billing_flags directly is still refused"
say "$(run -d after -tA -c "set role authenticated; select public._sync_resident_billing_flags_core('00000000-0000-0000-0000-000000000002');" 2>&1 | grep -c 'permission denied')" 1 "after: signed-in role cannot call the core"
say "$(check after "select has_function_privilege('anon','public._sync_resident_billing_flags_core(uuid)','execute')")" f "after: anon cannot execute the core"
say "$(check after "select has_function_privilege('authenticated','public.sync_resident_billing_flags(uuid)','execute')")" t "after: authenticated keeps execute on the guarded function"
# Re-apply is safe, rollback restores the old behaviour.
run -d after -q -f "$MIG" >/dev/null 2>&1
say "$(check after "select count(*) from public.resident_billing_flag where dismissed_at is null")" 2 "after: re-applying adds no duplicate rows"
run -d after -q -f "$RB" >/dev/null 2>&1
say "$(check after "select count(*) from pg_proc where proname='_sync_resident_billing_flags_core'")" 0 "rollback: core function removed"

# Role label column (20261218130600): only an account administrator may set it from a signed-in session.
LBL="$REPO/supabase/migrations/20261218130600_user_profile_display_role_label.sql"
createdb -h "$WORK/run" -p "$PORT" -U postgres lbl
run -d lbl -q -f "$T/00_fixture.sql" >/dev/null
run -d lbl -q -c "create function public.can_administer_user_accounts() returns boolean language sql stable as \$\$ select auth.uid() = '00000000-0000-0000-0000-0000000000a1'::uuid \$\$; grant select, update on public.user_profile to authenticated;" >/dev/null
run -d lbl -q -f "$LBL" >/dev/null
say "$(check lbl "select count(*) from information_schema.columns where table_name='user_profile' and column_name='display_role_label'")" 1 "label: column exists"
say "$(run -d lbl -tA -c "set role authenticated; select set_config('test.uid','00000000-0000-0000-0000-0000000000b2',false); update public.user_profile set display_role_label='Boss' where id='00000000-0000-0000-0000-0000000000b2';" 2>&1 | grep -c 'Only an account administrator')" 1 "label: a login cannot relabel itself"
run -d lbl -q -c "set role authenticated; select set_config('test.uid','00000000-0000-0000-0000-0000000000a1',false); update public.user_profile set display_role_label='Team Lead' where id='00000000-0000-0000-0000-0000000000b2';" >/dev/null
say "$(check lbl "select display_role_label from public.user_profile where id='00000000-0000-0000-0000-0000000000b2'")" "Team Lead" "label: an account administrator can set it"
run -d lbl -q -c "set role authenticated; select set_config('test.uid','00000000-0000-0000-0000-0000000000b2',false); update public.user_profile set is_active = true where id='00000000-0000-0000-0000-0000000000b2';" >/dev/null
say "$(check lbl "select is_active from public.user_profile where id='00000000-0000-0000-0000-0000000000b2'")" t "label: other edits by that login still work"
run -d lbl -q -f "$LBL" >/dev/null
say "$(check lbl "select count(*) from pg_trigger where tgname='trg_user_profile_guard_display_role_label'")" 1 "label: re-applying is safe"
! grep -q FAIL "$out" || { echo "FAIL found"; exit 1; }
echo "ALL PROOFS PASSED ($(grep -c PASS "$out") checks)"
