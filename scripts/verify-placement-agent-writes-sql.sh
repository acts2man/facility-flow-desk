#!/usr/bin/env bash
# Prove 20261128214500_placement_agent_no_financial_writes.sql on a throwaway PostgreSQL cluster. Nothing touches live.
#   ./scripts/verify-placement-agent-writes-sql.sh
# PostgreSQL refuses to run as root, so a root caller is re-run as the `postgres` user.
#
# Part 1 (always): the fixture is live-faithful (gate bodies verbatim from live, live policies and grants as of 2026-11-28).
#   Apply ONLY this migration; it must change exactly the two gate functions and nothing else (fingerprint diff), create no
#   policy, and make a bare placement agent unable to write the invoice header, billing profile and payer alias.
# Part 2 (when #1240's migration is present, or MONEY_MIGRATION=<path> is given): apply #1240 then this one, and this one then
#   #1240, on two fresh databases. Both must succeed (no 42710), end in the SAME fingerprint, share no policy name, and pass the
#   full 13-seat x every-table write matrix. Until #1240 is merged the part is skipped with a notice and the PR description
#   records that it was run by hand against the branch copy.
set -euo pipefail
if [ "$(id -u)" = "0" ]; then
  REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"; export REPO
  exec runuser -u postgres -- bash "$REPO/scripts/verify-placement-agent-writes-sql.sh" "$@"
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
T="$REPO/supabase/tests/placement_agent_writes"
MINE="$(ls "$REPO"/supabase/migrations/*_placement_agent_no_financial_writes.sql)"
[ "$(echo "$MINE" | wc -l)" = "1" ] || { echo "FAIL: expected exactly one placement_agent_no_financial_writes migration"; exit 1; }
MONEY="${MONEY_MIGRATION:-$(ls "$REPO"/supabase/migrations/*_rls_close_money_billing_tables.sql 2>/dev/null | head -1 || true)}"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55524}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
export PGHOST="$WORK/run" PGPORT="$PORT" PGUSER=postgres
psqlq() { psql -v ON_ERROR_STOP=1 -q "$@"; }
# roles are cluster-wide: create them once, then every fixture run skips that part
psqlq -d postgres -c "create role anon; create role authenticated; create role service_role bypassrls;" >/dev/null
fixture() { createdb "$1"; sed -e '/^create role /d' -e '/^alter role service_role/d' "$T/00_fixture.sql" | psqlq -d "$1" >/dev/null; }
fp() { psql -v ON_ERROR_STOP=1 -At -d "$1" -f "$T/99_fingerprint.sql"; }
policies() { grep '^P|' "$1" | sort || true; }

echo "== Part 1: this migration alone"
fixture s1
fp s1 > "$WORK/fp0"; [ "$(wc -l < "$WORK/fp0")" -gt 60 ] || { echo "FAIL: fingerprint looks empty"; exit 1; }
psqlq -d s1 -f "$MINE" >/dev/null
fp s1 > "$WORK/fp1"
psqlq -d s1 -f "$MINE" >/dev/null            # idempotent
fp s1 > "$WORK/fp1b"
cmp -s "$WORK/fp1" "$WORK/fp1b" && echo "PASS applying the migration twice leaves the fingerprint unchanged" || { echo "FAIL not idempotent"; exit 1; }
EXTRA="$(diff "$WORK/fp0" "$WORK/fp1" | grep '^[<>]' | grep -vE '^[<>] F\|can_(read|write)_billing_data\|' || true)"
[ -z "$EXTRA" ] && echo "PASS the migration changed ONLY the two gate functions (0 policy, grant, row-security or other lines changed)" \
                || { echo "FAIL unexpected change: $EXTRA"; exit 1; }
[ "$(diff "$WORK/fp0" "$WORK/fp1" | grep -c '^[<>] F|')" = "4" ] && echo "PASS exactly the two gate functions changed (4 diff lines: old and new for each)" \
                || { echo "FAIL gate function diff not 4 lines"; exit 1; }
[ -z "$(comm -13 <(policies "$WORK/fp0") <(policies "$WORK/fp1"))" ] && echo "PASS the migration creates no policy (so no name can collide with #1240)" \
                || { echo "FAIL the migration created a policy"; exit 1; }
psql -d s1 -f "$T/03_helpers.sql" -f "$T/01_proof.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee "$WORK/out1.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out1.txt" || { echo "FAIL found (part 1)"; exit 1; }
[ "$(grep -c PASS "$WORK/out1.txt")" -ge 13 ] || { echo "FAIL: fewer than 13 PASS lines in part 1"; exit 1; }

echo "== Part 2: order independence with #1240 (rls_close_money_billing_tables)"
if [ -z "$MONEY" ] || [ ! -f "$MONEY" ]; then
  echo "NOTICE #1240's migration (*_rls_close_money_billing_tables.sql) is not in this checkout; part 2 skipped."
  echo "ALL PROOFS PASSED (part 1 only)"; exit 0
fi
fixture ord_a; psqlq -d ord_a -f "$MONEY" >/dev/null; fp ord_a > "$WORK/fpM"; psqlq -d ord_a -f "$MINE" >/dev/null; fp ord_a > "$WORK/fpA"
fixture ord_b; psqlq -d ord_b -f "$MINE" >/dev/null;  psqlq -d ord_b -f "$MONEY" >/dev/null; fp ord_b > "$WORK/fpB"
echo "PASS #1240 then this migration: both applied with no error"
echo "PASS this migration then #1240: both applied with no error"
cmp -s "$WORK/fpA" "$WORK/fpB" && echo "PASS both orders end in the identical fingerprint ($(wc -l < "$WORK/fpA") lines: policies, row security, gate function hashes, grants)" \
                              || { echo "FAIL the two orders differ:"; diff "$WORK/fpA" "$WORK/fpB" | head; exit 1; }
MONEY_POL="$(comm -13 <(policies "$WORK/fp0") <(policies "$WORK/fpM"))"
SHARED="$(comm -12 <(echo "$MONEY_POL" | cut -d'|' -f2,3 | sort) <(comm -13 <(policies "$WORK/fp0") <(policies "$WORK/fp1") | cut -d'|' -f2,3 | sort) | grep -v '^$' || true)"
[ -z "$SHARED" ] && echo "PASS no policy name is created by both ($(echo "$MONEY_POL" | grep -c .) policies from #1240, 0 from this migration)" \
                 || { echo "FAIL shared policy names: $SHARED"; exit 1; }
for db in ord_a ord_b; do
  psql -d "$db" -f "$T/03_helpers.sql" -f "$T/02_matrix.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | sed "s/^/[$db] /" | tee -a "$WORK/out2.txt"
done
! grep -qE 'FAIL|ERROR' "$WORK/out2.txt" || { echo "FAIL found (part 2)"; exit 1; }
[ "$(grep -c PASS "$WORK/out2.txt")" = "10" ] || { echo "FAIL: expected 10 PASS lines (5 per order) in part 2"; exit 1; }
echo "ALL PROOFS PASSED"
