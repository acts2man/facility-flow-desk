#!/usr/bin/env bash
# Medication fields for the printed forms (migration 20270103133000) on a throwaway PostgreSQL cluster. Never touches the live database.
# As root: runuser -u postgres -- bash scripts/verify-medication-fields-forms-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55443}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 -q "$@"; }
cd "$REPO"
M=supabase/migrations/20270103133000_medication_fields_forms.sql
run -c "create table public.medication (id uuid primary key default gen_random_uuid(), resident_id uuid, medication_name text, dosage text, frequency text, route text, prescribing_physician text, start_date date, end_date date, status text default 'active', created_at timestamptz default now(), updated_at timestamptz default now()); insert into public.medication (resident_id, medication_name) values (gen_random_uuid(), 'Existing');" >/dev/null
echo "→ migration (twice: must be re-runnable)"
run -f $M >/dev/null; run -f $M >/dev/null
echo "→ behaviour"
out="$(run -A -t -F ' | ' -f supabase/tests/medication_fields_forms/01_behaviour.sql 2>&1 || true)"; echo "$out"
echo "$out" | grep -q '^FAIL\|ERROR' && { echo FAILED; exit 1; }
echo "$out" | grep -qE '^0 \| [0-9]+$' || { echo "FAILED (no summary)"; exit 1; }
echo "ALL PASS"
