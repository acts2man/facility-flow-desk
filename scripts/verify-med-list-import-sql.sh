#!/usr/bin/env bash
# Medication list import (migration 20261224041700) on a throwaway PostgreSQL cluster. Never touches the live database.
# As root: runuser -u postgres -- bash scripts/verify-med-list-import-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55441}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q "$@"; }
cd "$REPO"
T=supabase/tests/med_list_import
M=supabase/migrations/20261224041700_med_list_import_review.sql
run -f $T/01_fixture.sql >/dev/null
echo "→ migration (twice: must be re-runnable)"
run -f $M >/dev/null 2>&1; run -f $M >/dev/null 2>&1
echo "→ off switch (20270105041700, twice)"
S=supabase/migrations/20270105041700_med_ai_switches_overseer_scan.sql
run -c "create table if not exists public.overseer_rule (key text primary key, value jsonb not null, note text)" >/dev/null 2>&1
run -f $S >/dev/null 2>&1; run -f $S >/dev/null 2>&1
off="$(run -At -c "begin; insert into public.t_edit values ('00000000-0000-0000-0000-0000000000a1'); select set_config('request.jwt.claim.sub','00000000-0000-0000-0000-0000000000a1',false) is null; select public.med_list_read_start(gen_random_uuid(), 'x') ->> 'reason'; rollback;" | tail -1)"
[ "$off" = switched_off ] || { echo "FAILED: an editor was not refused while the switch is off ($off)"; exit 1; }
echo "PASS: switch off refuses an editor"
run -c "update public.overseer_rule set value = 'true'::jsonb where key = 'med_list_read_enabled'" >/dev/null
echo "→ behaviour with the switch on"
out="$(run -f $T/02_behaviour.sql 2>&1 || true)"; echo "$out"
echo "$out" | grep -q '| FAIL |\|^ERROR' && { echo FAILED; exit 1; }
echo "$out" | grep -qE '^ +0 \| +[0-9]+$' || { echo "FAILED (no summary)"; exit 1; }
echo "ALL PASS"
