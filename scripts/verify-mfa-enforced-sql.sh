#!/usr/bin/env bash
# Local proof for 20261216061000_mfa_enforced_in_database.sql on a throwaway PostgreSQL 16 cluster.
# Run as root: bash scripts/verify-mfa-enforced-sql.sh  (uses runuser -u postgres)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
B="${PG_BIN:-/usr/lib/postgresql/16/bin}"
D="$(mktemp -d)"; chown postgres "$D"; PORT=55441
runuser -u postgres -- "$B/initdb" -D "$D/data" -A trust >/dev/null
runuser -u postgres -- "$B/pg_ctl" -D "$D/data" -o "-p $PORT -k $D" -l "$D/log" start >/dev/null
trap 'runuser -u postgres -- "$B/pg_ctl" -D "$D/data" stop >/dev/null; rm -rf "$D"' EXIT
P() { runuser -u postgres -- "$B/psql" -h "$D" -p "$PORT" -v ON_ERROR_STOP=1 -q -X "$@"; }
P <<'SQL'
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create role authenticator noinherit login; grant anon, authenticated, service_role to authenticator;
create schema storage;
create table storage.objects (id int, bucket text);
create table public.communication_message (id int);
create table public.ticket_message (id int);
do $$ declare t text; begin
  foreach t in array array['storage.objects','public.communication_message','public.ticket_message'] loop
    execute format('alter table %s enable row level security', t);
    execute format('create policy authenticated_all on %s for all to authenticated using (true) with check (true)', t);
    execute format('grant all on %s to anon, authenticated, service_role', t);
    execute format('insert into %s (id) values (1), (2)', t);
  end loop; end $$;
grant usage on schema storage to anon, authenticated, service_role;
SQL
echo "apply migration (twice: must be idempotent)"
P -f "$ROOT/supabase/migrations/20261216061000_mfa_enforced_in_database.sql"
P -f "$ROOT/supabase/migrations/20261216061000_mfa_enforced_in_database.sql"
echo "checks"
P -c "begin;" -f "$ROOT/supabase/tests/mfa_enforced_in_database/01_checks.sql" -c "rollback;"
echo "rollback file, then re-apply"
P -f "$ROOT/supabase/rollbacks/20261216061000_rollback_mfa_enforced_in_database.sql"
n=$(P -At -c "select count(*) from pg_policies where policyname='mfa_aal2_required'")
s=$(P -At -c "select count(*) from pg_db_role_setting where array_to_string(setconfig, ',') like '%db_pre_request%'")
[ "$n" = 0 ] && [ "$s" = 0 ] || { echo "FAIL rollback left policies=$n settings=$s"; exit 1; }
echo "PASS rollback removes the gate and the 3 policies"
P -f "$ROOT/supabase/migrations/20261216061000_mfa_enforced_in_database.sql"
P -c "begin;" -f "$ROOT/supabase/tests/mfa_enforced_in_database/01_checks.sql" -c "rollback;"
echo "DONE"
