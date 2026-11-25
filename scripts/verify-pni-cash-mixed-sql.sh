#!/usr/bin/env bash
# Scratch Postgres proof of the production PNI cash allocation migration.
# No network credentials and no connection to real residents or payments.
set -euo pipefail

if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"
  chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55481}" \
    bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55481}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" \
  -l "$WORK/data/log" start >/dev/null

run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }

echo "scratch PNI fixture"
run -q -f "$REPO/supabase/tests/pni_cash_mixed/01_fixture.sql" >/dev/null
echo "real PNI allocation migration"
run -q -f "$REPO/supabase/migrations/20260824140200_apply_cash_allocation_pni.sql" >/dev/null
echo "synthetic PNI transaction and rollback behavior"
run -q -f "$REPO/supabase/tests/pni_cash_mixed/02_behaviour.sql"
echo "PASS: isolated SQL proof completed, scratch cluster destroyed on exit"
