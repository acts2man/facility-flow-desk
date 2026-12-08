#!/usr/bin/env bash
# Prove the overseer gate on the three time-card detector functions on a throwaway PostgreSQL cluster. Nothing touches the live database.
#   ./scripts/verify-overseer-timecard-function-gate-sql.sh     (PostgreSQL refuses to run as root; as root this script re-runs itself as a normal user)
# The fixture (supabase/tests/overseer_timecard_function_gate/00_fixture.sql) holds a small model of the tables the three functions touch,
# the ORIGINAL bodies (loaded from the rollback file) and the LIVE login ids, so the exact text of the live proof runs here unchanged.
# It proves the guard logic and the proof's own plumbing; it says nothing about live data. Then three deliberately WRONG migrations are run
# through the same proof; each must report FAIL.
set -euo pipefail
if [ -z "${T:-}" ]; then
  REPO="${REPO:-$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")/.." && pwd)}"
  T="$REPO/supabase/tests/overseer_timecard_function_gate"
  MIG="$(ls "$REPO"/supabase/migrations/*_overseer_timecard_function_gate.sql)"
  RB="$(ls "$REPO"/supabase/rollbacks/*_rollback_overseer_timecard_function_gate.sql)"
  LOCKMIG="$(ls "$REPO"/supabase/migrations/*_overseer_lock_fail_closed.sql)"
  python3 "$T/make_rollback.py" --check || { echo "FAIL: the rollback file is not what make_rollback.py derives from the migration"; exit 1; }
  W0="$(mktemp -d)"
  bash "$T/assemble_proof.sh" "$W0/live_proof.sql" 2>/dev/null
  bash "$T/check_outgoing.sh" "$W0/live_proof.sql" | tail -1
  # negative controls: the same proof assembled around a deliberately WRONG migration. Each must say FAIL.
  python3 - "$MIG" "$RB" "$W0" <<'PY'
import sys, re, pathlib
mig, rb, w = sys.argv[1:4]
m = pathlib.Path(mig).read_text()
BLOCK = re.compile(r"^[ \t]*-- guard begin (\w+)\n.*?^[ \t]*-- guard end \1\n", re.S | re.M)
# noop: the original bodies, no guard at all -> the overseers must NOT pass
pathlib.Path(w, "neg_noop.sql").write_text(pathlib.Path(rb).read_text())
# everyone: the guard condition is always true -> the seats that are not overseers must NOT pass
pathlib.Path(w, "neg_everyone.sql").write_text(m.replace("if (select public.overseer_lock_applies()) then", "if true then"))
# missing_unguarded: the missing-links check is left without its guard -> an overseer must NOT pass
pathlib.Path(w, "neg_missing_unguarded.sql").write_text(re.sub(r"^[ \t]*-- guard begin check_missing_timesheet_links\n.*?^[ \t]*-- guard end check_missing_timesheet_links\n", "", m, flags=re.S | re.M))
PY
  for neg in noop everyone missing_unguarded; do MIGRATION_FILE="$W0/neg_$neg.sql" bash "$T/assemble_proof.sh" "$W0/negproof_$neg.sql" 2>/dev/null; done
  if [ "$(id -u)" = "0" ]; then
    id pgtest >/dev/null 2>&1 || useradd -m pgtest
    COPY="$(mktemp -d)"; mkdir -p "$COPY/t"; cp "$T"/*.sql "$COPY/t/"; cp "$MIG" "$COPY/mig.sql"; cp "$RB" "$COPY/rb.sql"; cp "$LOCKMIG" "$COPY/lock.sql"
    cp "$W0"/*.sql "$COPY/"; cp "${BASH_SOURCE[0]:-$0}" "$COPY/run.sh"; chmod -R a+rX "$COPY"
    rc=0; su pgtest -s /bin/bash -c "T='$COPY/t' MIG='$COPY/mig.sql' RB='$COPY/rb.sql' LOCKMIG='$COPY/lock.sql' W0='$COPY' bash '$COPY/run.sh'" || rc=$?
    rm -rf "$COPY" "$W0"; exit $rc
  fi
  export W0
fi
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
WORK="$(mktemp -d)"; PORT="${PGPORT:-55581}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
P() { psql -h "$WORK/run" -p "$PORT" -U postgres -d "$1" -q "${@:2}"; }
fresh() { createdb -h "$WORK/run" -p "$PORT" -U postgres "$1"; P "$1" -v ON_ERROR_STOP=1 -v lockmig="$LOCKMIG" -v rollback="$RB" -f "$T/00_fixture.sql" >/dev/null; }
report() { sed -e 's/^psql:[^ ]* ERROR:  //' "$1" | grep -E '^(PROOF_REPORT|[ABC]\. |PASS|FAIL|INFO|SUMMARY|   \()' | cut -c1-330; }

echo "=== the live proof's exact text, against the local model ==="
fresh t1
P t1 -f "$W0/live_proof.sql" > "$WORK/out.txt" 2>&1 || true
report "$WORK/out.txt"
grep -q 'PROOF_REPORT' "$WORK/out.txt" || { echo "FAIL: the proof did not reach its report"; sed -n 1,15p "$WORK/out.txt"; exit 1; }
grep -qE '^SUMMARY  PASS [0-9]+  FAIL 0$' "$WORK/out.txt" || { echo "FAIL: the proof reported failures"; exit 1; }
[ "$(grep -c '^PASS' "$WORK/out.txt")" -ge 25 ] || { echo "FAIL: fewer than 25 PASS lines"; exit 1; }
# the model must actually exercise the functions (otherwise 'identical' would mean 'both empty')
grep -q 'mismatched(real): yes, missing: yes, coverage: yes' "$WORK/out.txt" || { echo "FAIL: in the model the nightly calls do not all write something, so 'identical' would be vacuous"; exit 1; }
grep -q 'mismatched(dry) 2->2 rows' "$WORK/out.txt" || { echo "FAIL: the model's mismatched check does not return its 2 rows"; exit 1; }

echo "=== the proof rolled back: the model is exactly as it was ==="
P t1 -At -c "select count(*) from public.system_alert" | grep -qx 0 || { echo "FAIL: the proof left an alert behind"; exit 1; }
P t1 -At -c "select count(*) from public.timesheet_link_dispatch" | grep -qx 0 || { echo "FAIL: the proof left a queued send behind"; exit 1; }
P t1 -At -c "select md5(prosrc) from pg_proc where proname='check_missing_timesheet_links'" > "$WORK/orig_missing.md5"
P t1 -At -c "select count(*) from pg_proc where prosrc like '%guard begin%'" | grep -qx 0 || { echo "FAIL: a guard block survived the rollback of the proof"; exit 1; }
echo "ok"

echo "=== apply twice is harmless; the rollback file restores the originals ==="
fresh t2
P t2 -v ON_ERROR_STOP=1 -f "$MIG" >/dev/null; P t2 -v ON_ERROR_STOP=1 -f "$MIG" >/dev/null
P t2 -At -c "select count(*) from pg_proc where proname in ('check_mismatched_timesheet_links','check_missing_timesheet_links','check_pay_period_coverage') and (length(prosrc) - length(replace(prosrc,'guard begin',''))) / length('guard begin') = 1" | grep -qx 3 || { echo "FAIL: not exactly one guard block per function after applying twice"; exit 1; }
P t2 -At -c "select count(*) from pg_proc where proname in ('check_mismatched_timesheet_links','check_missing_timesheet_links','check_pay_period_coverage') and has_function_privilege('anon', oid, 'execute')" | grep -qx 0 || { echo "FAIL: anon can run one of the functions"; exit 1; }
P t2 -v ON_ERROR_STOP=1 -f "$RB" >/dev/null
P t2 -At -c "select md5(string_agg(md5(prosrc), '|' order by proname)) from pg_proc where proname in ('check_mismatched_timesheet_links','check_missing_timesheet_links','check_pay_period_coverage')" > "$WORK/after_rb.md5"
P t1 -At -c "select md5(string_agg(md5(prosrc), '|' order by proname)) from pg_proc where proname in ('check_mismatched_timesheet_links','check_missing_timesheet_links','check_pay_period_coverage')" > "$WORK/orig.md5"
cmp -s "$WORK/after_rb.md5" "$WORK/orig.md5" || { echo "FAIL: the rollback file did not restore the original bodies"; exit 1; }
echo "ok"

echo "=== negative controls: the same proof around a WRONG migration must say FAIL ==="
for neg in noop everyone missing_unguarded; do
  fresh "n_$neg"
  P "n_$neg" -f "$W0/negproof_$neg.sql" > "$WORK/neg_$neg.txt" 2>&1 || true
  f="$(grep -E 'SUMMARY' "$WORK/neg_$neg.txt" | sed 's/^psql:[^ ]* ERROR:  //')"
  echo "negative control '$neg': $f"
  echo "$f" | grep -qE 'FAIL [1-9]' || { echo "FAIL: the proof did not catch the wrong migration '$neg'"; exit 1; }
done
echo "ALL PROOFS PASSED"
