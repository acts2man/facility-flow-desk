#!/usr/bin/env bash
# Throwaway-PostgreSQL proof for the activation checklist tasks + warn-only proration guard.
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55437}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null; mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null; sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
cd "$REPO"
run -q -f supabase/tests/activation_verify_proration/01_fixture.sql >/dev/null
run -q -f supabase/migrations/20261222171730_activation_verify_tasks_proration_guard.sql >/dev/null
run -q -f supabase/migrations/20261222171730_activation_verify_tasks_proration_guard.sql >/dev/null  # re-apply is safe
run -f supabase/tests/activation_verify_proration/02_behaviour.sql 2>&1 | grep -E 'NOTICE|ERROR|ASSERT|assert' || true
