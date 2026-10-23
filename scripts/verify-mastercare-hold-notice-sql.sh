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
    try: ok = cond()
    except Exception as e: ok = False; what += f" ({e})"
    if not ok: fails.append(f"{k}: {what} -> {json.dumps(r.get(k))[:300]}")
ref = lambda k, code: r[k].get("result") == "REFUSED" and r[k].get("sqlstate") == code
ok = lambda k: r[k].get("result") == "ALLOWED"
NINA, TROY = "nina@example.test", "troy@example.test"
expect("B1", lambda: r["B1"] == [], "nothing before 48h")
expect("B2", lambda: sum(x["action"] == "would create" for x in r["B2"]) == 33, "33 would-create rows (11 holds x 3)")
expect("B2", lambda: any("Recuperative" in x["action"] for x in r["B2"] if x["hold"] == "F"), "Recuperative refused")
expect("B2", lambda: any("reason" in x["action"] for x in r["B2"] if x["hold"] == "G"), "AWOL reason refused")
expect("B2", lambda: all(x["reviewer"] == (TROY if x["assignee"] == NINA else NINA) for x in r["B2"] if x["action"] == "would create"), "reviewer Nina; Nina's own copy -> app_manager")
expect("B3", lambda: r["B3"]["tasks"] == 0, "dry run writes nothing")
expect("B4", lambda: r["B4"].get("created") == 33, "33 created")
expect("B5", lambda: r["B5"]["priority"] == "high" and r["B5"]["alerts"] == 1 and r["B5"]["status"] == "pending", "copy shape")
expect("B7", lambda: r["B7"] == {"tasks": 33, "alerts": 33, "tasks_for_F_recuperative": 0, "tasks_for_G_awol": 0}, "totals")
expect("B8", lambda: r["B8"].get("skipped: already created") == 33 and "created" not in r["B8"], "re-run creates nothing")
expect("R0", lambda: r["R0"]["returned"] == 1, "resolve_alert_tasks closes the other task only")
expect("R1", lambda: r["R1"]["other_task"] == "cancelled" and r["R1"]["hold_B_copies"] == ["pending"] * 3, "resolve_alert_tasks works and skips notice tasks")
for k in ("C1", "C2", "C3", "C5", "C7", "C8", "C9", "C10", "D9", "S4"): expect(k, lambda k=k: ref(k, "23514"), "refused")
for k in ("C4", "C6", "D1", "D2", "D3"): expect(k, lambda k=k: ref(k, "42501"), "refused 42501")
expect("C11", lambda: ok("C11"), "sweep / activity fields still writable")
expect("D4", lambda: ref("D4", "22023"), "blank reason refused")
expect("D5", lambda: r["D5"] == {"closed": 3}, "skip closes 3")
expect("D6", lambda: all(x["status"] == "cancelled" and len(x["events"]) == 1 and x["open_alerts"] == 0 for x in r["D6"]), "3 cancelled, 1 event each")
expect("D7", lambda: r["D7"]["notification_sent"] is False and r["D7"]["status"] == "active", "skip leaves the hold untouched")
for k in ("D8", "S3", "E4", "E5", "E6"): expect(k, lambda k=k: ref(k, "55000"), "refused 55000")
expect("S8", lambda: ok("S8") and r["S8"]["value"] == "0", "repeat record_sent is safe")
expect("S12b", lambda: ok("S12b") and r["S12b"]["value"] == "0", "repeat return record is safe")
expect("M2b", lambda: "may have reached MasterCare" in r["M2b"], "honest takeover note")
expect("L1", lambda: ok("L1") and r["L1"]["value"] == "3", "a future claim time counts as dead")
expect("D10", lambda: r["D10"] == "refused: the notice was skipped", "skipped hold not eligible")
expect("D11", lambda: r["D11"] == "refused: the notice was skipped", "skipped hold cannot be claimed")
expect("E1", lambda: r["E1"] == {"closed": 3}, "by-hand closes 3")
expect("E2", lambda: r["E2"]["method"] == "by_hand" and r["E2"]["sent_at_set"] and r["E2"]["status"] == "active", "hold stamped by_hand")
expect("E3", lambda: all(x["status"] == "approved" and x["actors"] == [NINA] for x in r["E3"]), "approved, actor Nina")
expect("F1", lambda: r["F1"]["status"] == "returned" and r["F1"]["notification_sent"] is False, "hold columns as written")
expect("F2", lambda: all(x["status"] == "cancelled" for x in r["F2"]), "return cancels copies")
expect("F3", lambda: r["F3"] == "refused: no leave notice was recorded", "no return notice without a leave notice")
expect("S1", lambda: r["S1"] == "ok", "first claim wins")
expect("S2", lambda: r["S2"].startswith("refused"), "second claim refused")
expect("S5", lambda: ok("S5") and r["S5"]["value"] == "3", "record closes 3")
expect("S6", lambda: all(x["status"] == "approved" and x["actors"] == ["esther@example.test"] and "To: coc@mastercareplan.com" in x["note"] and x["open_alerts"] == 0 for x in r["S6"]), "approved, actor Esther, To/From in note")
expect("S7", lambda: r["S7"] == {"method": "crm", "sent_at_set": True, "notification_sent": True}, "hold stamped crm")
expect("S9", lambda: r["S9"] == "ok", "return eligible")
expect("S10", lambda: r["S10"] == "ok", "return claim")
expect("S11", lambda: r["S11"].startswith("refused"), "second return claim refused")
expect("S12", lambda: ok("S12"), "return recorded")
expect("S13", lambda: r["S13"]["return_sent_at_set"] and r["S13"]["return_notification_sent"], "return stamped")
expect("J0", lambda: r["J0"] == "ok", "claim J")
expect("J1", lambda: r["J1"] == ["pending"] * 3, "return mid-send leaves copies for the send")
expect("J3", lambda: r["J3"] == ["approved"] * 3, "record closes them")
expect("I1", lambda: "billing@" in r["I1"], "billing@ refused")
expect("I1b", lambda: "billing@" in r["I1b"], "billing+x@ refused")
expect("I9b", lambda: ref("I9b", "55000"), "Mark refused while a send is in progress")
expect("S14", lambda: r["S14"]["check"] == "refused: return notice already sent" and r["S14"]["claim"] == "refused: return notice already sent", "no second return notice")
for k in ("L0", "M0", "N0"): expect(k, lambda k=k: r[k] == "ok", "claim")
expect("M1", lambda: ref("M1", "55000"), "fresh claim blocks Skip")
expect("M2", lambda: ok("M2") and r["M2"]["value"] == "3", "dead claim taken over by Skip")
expect("M3", lambda: r["M3"] == {"copies": ["cancelled"] * 3, "notification_sent": False}, "copies closed, claim released")
expect("N1", lambda: r["N1"] is True, "release")
expect("N2", lambda: r["N2"] == {"copies": ["cancelled"] * 3, "note": 1}, "release on an ended hold closes copies + note")
expect("O1", lambda: r["O1"] == [[None]] * 3, "system change: no person named")
expect("P1", lambda: ok("P1") and r["P1"]["value"] == "0", "Mark with no copies works")
expect("I2", lambda: "not at mastercareplan.com" in r["I2"], "other domain refused")
expect("I3", lambda: "no hold notice address" in r["I3"], "blank refused")
expect("I4", lambda: "one plain" in r["I4"], "two addresses refused")
expect("I5", lambda: r["I5"] == {"email": "coc@mastercareplan.com", "refusal": None}, "recipient")
expect("I7", lambda: r["I7"] is True and r["I8"] is False, "release undoes the claim")
expect("I10", lambda: r["I10"] == {"closed": 3} and r["I10b"]["method"] == "by_hand", "Mark by hand recovers a stuck claim")
expect("I11", lambda: all("Recuperative" in v for v in r["I11"].values()), "Recuperative claims refused")
expect("K1", lambda: not any(x["hold"] == "A" and x["action"] in ("created", "would create") for x in r["K1"]), "a new assignee never revives a skipped notice")
expect("F4", lambda: all(x["status"] == "cancelled" for x in r["F4"]), "delete cancels copies")
expect("H1", lambda: sum(n["body"] == "Hold ended before MasterCare notice was sent." for n in r["H1"]) == 4, "4 hold-ended notes (C, D, N, O); none for J or M")
expect("H2", lambda: r["H2"] == {"n": 0}, "no failure alerts")
expect("H3", lambda: r["H3"] == {"rpc": "", "sibling": "", "actor": ""}, "flags restored")
if fails:
    print("FAIL"); [print("  " + f) for f in fails]; sys.exit(1)
print(f"PASS: {len(r)} result rows checked")
PY
