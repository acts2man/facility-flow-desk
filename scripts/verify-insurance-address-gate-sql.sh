#!/usr/bin/env bash
# Prove 20261225140000_insurance_mailing_address_gate.sql on a throwaway PostgreSQL cluster. Nothing touches live.
#   runuser -u postgres -- bash scripts/verify-insurance-address-gate-sql.sh
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done; export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55443}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null; mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null; sleep 2
createdb -h "$WORK/run" -p "$PORT" -U postgres t
cd "$REPO"
psql -h "$WORK/run" -p "$PORT" -U postgres -d t -v ON_ERROR_STOP=1 -f supabase/tests/insurance_address_gate/proof.sql 2>&1 | grep -E 'PASS|FAIL|ERROR|assert' | tee "$WORK/out.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" && echo ALL PROOFS PASSED
