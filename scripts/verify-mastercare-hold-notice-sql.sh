#!/usr/bin/env bash
# Run 20261021024056_mastercare_hold_notice_tasks (twice, to prove a re-run is
# clean) and its behaviour proofs against a throwaway PostgreSQL cluster.
# Nothing here touches the live database.
#
#   ./scripts/verify-mastercare-hold-notice-sql.sh
#
# Requires a local PostgreSQL 15+ (`initdb`, `pg_ctl`, `psql`). The cluster is
# created under a temporary directory and removed on exit.
set -euo pipefail

for d in /usr/lib/postgresql/*/bin; do
  [ -x "$d/initdb" ] && PATH="$d:$PATH"
done
export PATH

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
WORK="$(mktemp -d)"
PORT="${PGPORT:-55441}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT

initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" \
       -l "$WORK/data/log" start >/dev/null
sleep 2

run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }

echo "→ fixture (live shapes: task, task_event, system_alert, resident_note, holds, payers, users)"
run -q -f "$REPO/supabase/tests/mastercare_hold_notice/01_fixture.sql" >/dev/null

echo "→ 20261021024056_mastercare_hold_notice_tasks"
run -q -f "$REPO/supabase/migrations/20261021024056_mastercare_hold_notice_tasks.sql" 2>&1 | grep -v NOTICE || true
echo "→ applied a second time (re-run)"
run -q -f "$REPO/supabase/migrations/20261021024056_mastercare_hold_notice_tasks.sql" 2>&1 | grep -v NOTICE || true

echo "→ behaviour (inside a transaction; results come back in the final error)"
OUT="$(run -c 'begin;' -f "$REPO/supabase/tests/mastercare_hold_notice/02_behaviour.sql" 2>&1 || true)"
JSON="$(printf '%s\n' "$OUT" | sed -n 's/.*RESULTS_B: //p' | head -1)"
[ -n "$JSON" ] || { echo "$OUT"; echo "FAIL: no results"; exit 1; }

python3 -I - "$JSON" <<'PY'
import json, sys
r = {x["label"].split(" ")[0]: x["data"] for x in json.loads(sys.argv[1])}
fails = []
def expect(k, cond, what):
    if not cond: fails.append(f"{k}: {what} -> {json.dumps(r.get(k))}")
refused = lambda k, code: r[k].get("result") == "REFUSED" and r[k].get("sqlstate") == code
expect("B1", r["B1"] == [], "nothing before 48h")
b2 = r["B2"]
expect("B2", sum(1 for x in b2 if x["action"] == "would create") == 15, "15 would-create rows (5 holds x 3)")
expect("B2", any("Recuperative" in x["action"] for x in b2 if x["hold"] == "F"), "Recuperative refused")
expect("B2", any("reason" in x["action"] for x in b2 if x["hold"] == "G"), "AWOL reason refused")
expect("B2", all(x["reviewer"] == ("troy@example.test" if x["assignee"] == "nina@example.test" else "nina@example.test")
                 for x in b2 if x["action"] == "would create"), "reviewer Nina, Nina's own copy -> app_manager")
expect("B3", r["B3"]["tasks"] == 0, "dry run writes nothing")
expect("B4", r["B4"].get("created") == 15, "15 created")
expect("B7", r["B7"] == {"tasks": 15, "alerts": 15, "tasks_for_F_recuperative": 0, "tasks_for_G_awol": 0}, "totals")
expect("B8", r["B8"].get("skipped: already created") == 15 and "created" not in r["B8"], "re-run creates nothing")
for k in ("C1", "C2", "C3", "C5", "C7"): expect(k, refused(k, "23514"), "refused")
for k in ("C4", "C6", "D1", "D2", "D3"): expect(k, refused(k, "42501"), "refused 42501")
expect("D4", refused("D4", "22023"), "blank reason refused")
expect("D5", r["D5"] == {"closed": 3}, "skip closes 3")
expect("D6", all(x["status"] == "cancelled" and len(x["events"]) == 1 and x["open_alerts"] == 0 for x in r["D6"]), "all 3 cancelled, 1 event each")
expect("D7", r["D7"]["notification_sent"] is False and r["D7"]["status"] == "active", "skip leaves hold untouched")
expect("D8", refused("D8", "55000"), "second skip refused")
expect("D9", refused("D9", "23514"), "reopen refused")
expect("E1", r["E1"] == {"closed": 3}, "by-hand closes 3")
expect("E2", r["E2"]["method"] == "by_hand" and r["E2"]["sent_at_set"] and r["E2"]["status"] == "active", "hold stamped by_hand")
expect("E3", all(x["status"] == "approved" for x in r["E3"]), "all approved")
for k in ("E4", "E5", "E6"): expect(k, refused(k, "55000"), "refused")
expect("F1", r["F1"]["status"] == "returned" and r["F1"]["notification_sent"] is False, "hold columns as written")
expect("F2", all(x["status"] == "cancelled" for x in r["F2"]), "return cancels copies")
expect("F3", r["F3"] == "refused: no leave notice was recorded", "no return notice without leave notice")
expect("F4", all(x["status"] == "cancelled" for x in r["F4"]), "delete cancels copies")
expect("G1", refused("G1", "23514"), "claimed-but-unconfirmed cannot close")
expect("G2", all(x["status"] == "approved" and x["note"] == "Sent to MasterCare by Esther Waqalala" for x in r["G2"]), "sibling close copies the note")
expect("G3", r["G3"] == {"return": "ok", "leave": "refused: hold is not active"}, "return eligible")
expect("G4", all("Recuperative" in v for v in r["G4"].values()), "Recuperative refused both kinds")
expect("H1", sum(1 for n in r["H1"] if n["body"] == "Hold ended before MasterCare notice was sent.") == 2 and len(r["H1"]) == 4, "4 resident notes")
expect("H2", r["H2"] == {"n": 0}, "no failure alerts")
if fails:
    print("FAIL"); [print("  " + f) for f in fails]; sys.exit(1)
print(f"PASS: {len(r)} checks")
PY
