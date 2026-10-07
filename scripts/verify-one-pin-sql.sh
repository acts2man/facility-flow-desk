#!/usr/bin/env bash
# Prove the one-PIN migration (20261007021931_unified_six_digit_pin.sql)
# against a throwaway PostgreSQL cluster. Nothing here touches the live database.
#
#   ./scripts/verify-one-pin-sql.sh
#
# Order: the pin_locked_documents fixture, this suite's extra fixture, the 15
# LIVE function definitions (supabase/rollback/...before.sql), a seed that
# proves the live reveal_ssn works with an old 4-digit PIN, the two migrations
# (the second applied twice, to prove it re-runs cleanly), the weak-PIN guard
# migration (also twice), then behaviour and the weak-PIN proofs.
# Finally prints a unified diff of each of the 11 replaced functions, live
# definition vs. the definition after the migration.
set -euo pipefail

if [ "$(id -u)" = "0" ] && command -v runuser >/dev/null; then
  SCRATCH="$(mktemp -d)"; chown nobody "$SCRATCH"
  exec runuser -u nobody -- env TMPDIR="$SCRATCH" HOME="$SCRATCH" PGPORT="${PGPORT:-55448}" ONE_PIN_DIFF_DIR="${ONE_PIN_DIFF_DIR:-}" \
       bash "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/$(basename "${BASH_SOURCE[0]}")" "$@"
fi

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T1="$REPO/supabase/tests/pin_locked_documents"
T="$REPO/supabase/tests/one_pin"
LIVE="$REPO/supabase/rollback/20261007_one_pin_live_functions_before.sql"
M1="$REPO/supabase/migrations/20261007021930_pin_locked_sensitive_documents.sql"
M2="$REPO/supabase/migrations/20261007021931_unified_six_digit_pin.sql"
M3="$REPO/supabase/migrations/20261007222445_weak_pin_guard.sql"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55448}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -E UTF8 --locale=C -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" \
       -l "$WORK/data/log" start >/dev/null
sleep 2

run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
quiet() { PGOPTIONS="-c client_min_messages=warning" run -q "$@" >/dev/null; }

echo "→ fixtures"
quiet -f "$T1/01_fixture.sql"
quiet -f "$T/01_fixture.sql"
echo "→ 15 live function definitions"
quiet -f "$LIVE"
echo "→ seed + before-check"
run -q -f "$T/02_seed_before.sql" 2>&1 | sed -e 's/^psql:.*WARNING:  //'

SIGS="edit_ssn reveal_ssn save_staff_tax_id save_vendor_tax_id reveal_admin_secret save_admin_secret reveal_facility_credential save_facility_credential verify_ssn_pin get_ssn_pin_status set_ssn_pin admin_reset_ssn_pin _check_sensitive_doc_pin sensitive_doc_pin_status set_sensitive_doc_pin verify_sensitive_doc_pin admin_reset_sensitive_doc_pin _can_access_sensitive_docs _guard_pin_locked_resident_document"
dump() {
  run -At -c "select p.proname||'__'||pronargs, pg_get_functiondef(p.oid) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
              where n.nspname='public' and p.proname = any(string_to_array('${SIGS// /,}', ',')) order by 1" -F $'\x1f' -R $'\x1e' > "$1"
}
dump "$WORK/before.txt"

echo "→ $(basename "$M1")"
quiet -f "$M1"
echo "→ $(basename "$M2") (applied twice)"
quiet -f "$M2"
quiet -f "$M2"
dump "$WORK/after.txt"
# md5 computed inside Postgres (as the live dry run's step 02 does), not over
# psql's output, which appends a newline after the last record.
AFTER_MD5="$(run -At -c "select p.proname||'__'||pronargs||' '||md5(pg_get_functiondef(p.oid)) from pg_proc p join pg_namespace n on n.oid=p.pronamespace
                         where n.nspname='public' and p.proname = any(string_to_array('${SIGS// /,}', ',')) order by 1")"

echo "→ $(basename "$M3") (applied twice)"
quiet -f "$M3"
quiet -f "$M3"

echo "→ behaviour"
run -q -f "$T/03_behaviour.sql" 2>&1 | sed -e 's/^psql:.*WARNING:  //'
echo "→ weak-PIN guard"
run -q -v weak="$(cat "$T/weak_pin_examples.json")" -f "$T/04_weak_pin.sql" 2>&1 | sed -e 's/^psql:.*WARNING:  //'

if [ -n "${ONE_PIN_DIFF_DIR:-}" ]; then
  mkdir -p "$ONE_PIN_DIFF_DIR"
  printf '%s\n' "$AFTER_MD5" > "$ONE_PIN_DIFF_DIR/after_md5.txt"
  python3 - "$WORK/before.txt" "$WORK/after.txt" "$ONE_PIN_DIFF_DIR" <<'PY'
import sys, difflib, pathlib
def load(p):
    out = {}
    for rec in pathlib.Path(p).read_text().split('\x1e'):
        if '\x1f' in rec:
            k, v = rec.split('\x1f', 1); out[k.strip()] = v
    return out
b, a = load(sys.argv[1]), load(sys.argv[2])
for k in sorted(b):
    if k not in a or k.startswith(('get_ssn_pin_status', 'set_ssn_pin', 'admin_reset_ssn_pin')) or k in b and not b[k]:
        continue   # pass-throughs, or new in this change: no live 'before' to diff
    d = ''.join(difflib.unified_diff(b[k].replace('\r\n','\n').splitlines(True), a[k].splitlines(True),
                                     f'live/{k}', f'after/{k}', n=1))
    pathlib.Path(sys.argv[3], k + '.diff').write_text(d)
print(f"diffs written: {len(list(pathlib.Path(sys.argv[3]).glob('*.diff')))}")
PY
fi
