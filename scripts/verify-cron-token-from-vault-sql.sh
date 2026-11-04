#!/usr/bin/env bash
# Prove the cron_token_from_vault migration on a throwaway PostgreSQL cluster (stand-ins for pg_cron, Vault and pg_net).
# Nothing here touches the live database, and every token in the fixtures is made up.
#
#   ./scripts/verify-cron-token-from-vault-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIG="$(ls "$REPO"/supabase/migrations/*_cron_token_from_vault.sql | head -1)"
T="$REPO/supabase/tests/cron_token_from_vault"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55434}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
quiet() { grep -E 'PASS|FAIL|ERROR' || true; }

echo "== happy path: fixture -> migration -> behaviour -> migration again -> idempotency"
createdb -h "$WORK/run" -p "$PORT" -U postgres happy
run -d happy -q -f "$T/01_fixture.sql" >/dev/null
run -d happy -q -f "$MIG" 2>&1 | quiet
run -d happy -f "$T/02_behaviour.sql" 2>&1 | quiet | tee "$WORK/out.txt"
run -d happy -q -f "$MIG" 2>&1 | quiet
run -d happy -f "$T/03_rerun.sql" 2>&1 | quiet | tee -a "$WORK/out.txt"
[ "$(grep -c '^psql.*PASS\|PASS' "$WORK/out.txt")" -ge 6 ] || { echo "FAIL: fewer than 6 PASS lines"; exit 1; }
! grep -q FAIL "$WORK/out.txt" || { echo "FAIL found"; exit 1; }

refuse() { # name, setup sql
  createdb -h "$WORK/run" -p "$PORT" -U postgres "$1"
  run -d "$1" -q -f "$T/01_fixture.sql" >/dev/null
  run -d "$1" -q -c "$2" >/dev/null
  if run -d "$1" -q -f "$MIG" >"$WORK/$1.out" 2>&1; then echo "FAIL: migration was NOT refused for case $1"; exit 1; fi
  run -d "$1" -f "$T/04_assert_unchanged.sql" 2>&1 | quiet
  echo "   refused ($1): $(grep -m1 -o 'cron job.*not found\|cron job.*no longer calls [a-z-]*\|Vault secret.*empty\|missing or empty' "$WORK/$1.out" | head -1)"
}
echo "== refusal cases (migration must abort and change nothing)"
refuse missing_job    "delete from cron.job where jobid = 7"
refuse missing_secret "delete from vault.decrypted_secrets where name = 'timesheet_cron_token'"
refuse empty_secret   "update vault.decrypted_secrets set decrypted_secret = '' where name = 'timesheet_cron_token'"
refuse repointed_job  "update cron.job set command = replace(command, '/send-timesheet-reminders', '/some-other-function') where jobid = 7"
echo "ALL PROOFS PASSED"
