#!/usr/bin/env bash
# Proof for the agent's live schema snapshot, on a throwaway PostgreSQL cluster.
# Nothing touches the live database. PostgreSQL refuses to run as root: use a normal user.
set -euo pipefail
for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done
export PATH
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
T="$REPO/supabase/tests/ai_dev_schema_snapshot"
WORK="$(mktemp -d)"; PORT="${PGPORT:-55533}"
trap 'pg_ctl -D "$WORK/data" stop -m immediate >/dev/null 2>&1 || true; rm -rf "$WORK"' EXIT
initdb -U postgres -A trust -D "$WORK/data" >/dev/null
mkdir -p "$WORK/run"
pg_ctl -D "$WORK/data" -o "-k $WORK/run -p $PORT -c listen_addresses=''" -l "$WORK/data/log" start >/dev/null
sleep 2
run() { psql -h "$WORK/run" -p "$PORT" -U postgres -v ON_ERROR_STOP=1 "$@"; }
createdb -h "$WORK/run" -p "$PORT" -U postgres t
run -d t -q -f "$T/00_fixture.sql" >/dev/null
run -d t -q -f "$REPO"/supabase/migrations/*_ai_dev_schema_snapshot.sql >/dev/null
run -d t -f "$T/01_proof.sql" 2>&1 | grep -E 'PASS|FAIL|ERROR' | tee "$WORK/out.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }

# End to end: the snapshot this function returns must build a valid baseline
# file with no human saving seven .txt files by hand.
run -d t -At -c "select public.ai_dev_schema_snapshot()" > "$WORK/snapshot.json"
node "$REPO/scripts/agent/db-baseline.mjs" --snapshot "$WORK/snapshot.json" --out "$WORK/db-baseline.json" >/dev/null
node -e '
  const fs = require("fs");
  const b = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
  const raw = fs.readFileSync(process.argv[1], "utf8");
  const fail = (m) => { console.log("FAIL " + m); process.exit(1); };
  if (!b.tables.some((t) => t.name === "widget")) fail("the built baseline lost the tables");
  if (!b.policies.some((p) => p.name === "widget_all" && p.using === "OPEN")) fail("the built baseline lost the policy shape");
  if (!b.crons.some((c) => c.jobname === "widget-daily" && c.calls_edge_function === "widget-sweep")) fail("the built baseline lost the cron callee");
  if (raw.includes("SUPERSECRET_TOKEN_VALUE")) fail("a cron token reached the baseline file");
  if (raw.includes("cron_token_ABCDEF")) fail("a function body reached the baseline file");
  if (raw.includes("troy@example-not-real.test")) fail("a policy literal reached the baseline file");
  if (raw.includes("A_ROW_VALUE_THAT_MUST_NOT_APPEAR")) fail("application row data reached the baseline file");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(b.read_at)) fail("read_at is not a date");
  console.log("PASS the snapshot builds a valid baseline with nothing sensitive in it");
' "$WORK/db-baseline.json" | tee -a "$WORK/out.txt"
! grep -qE 'FAIL|ERROR' "$WORK/out.txt" || { echo "FAIL found"; exit 1; }

echo "ai_dev_schema_snapshot: $(grep -c PASS "$WORK/out.txt") checks passed, 0 failed"
