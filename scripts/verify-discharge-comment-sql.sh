#!/usr/bin/env bash
# Run the discharge-comment proof in a disposable PostgreSQL cluster.
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
work="$(mktemp -d)"
port="${PGPORT:-55482}"
trap 'pg_ctl -D "$work/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$work"' EXIT

initdb -U postgres -A trust -E UTF8 --locale=C -D "$work/data" >/dev/null
mkdir -p "$work/socket"
pg_ctl -D "$work/data" -o "-k $work/socket -p $port -c listen_addresses=''" -l "$work/data/log" start >/dev/null
psql -h "$work/socket" -p "$port" -U postgres -v ON_ERROR_STOP=1 \
  -f "$repo/supabase/tests/discharge_comment/01_fixture.sql" \
  -f "$repo/supabase/migrations/20261125195615_edit_resident_discharge_comment.sql" \
  -f "$repo/supabase/tests/discharge_comment/02_behavior.sql"
