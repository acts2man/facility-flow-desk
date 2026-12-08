#!/usr/bin/env bash
# Builds the LIVE rolled-back proof for 20261204016000_overseer_timecard_lock.sql with the two migration texts inlined, and prints the
# fingerprints a second reader needs to confirm it is the same text.
#   assemble_proof.sh OUT.sql
# Inlined: (1) the migration under test, (2) PR #1395's migration (the view-only scheduling board's door). #1395's file is read from
# supabase/migrations/*_overseer_schedule_read.sql when it is on this branch, else from the remote branch origin/claude/overseer-schedule-view
# (git fetch origin claude/overseer-schedule-view first). Override for the offline syntax check with BOARD_MIGRATION_FILE=path.
# Whole-line "--" comments of the inlined migrations are dropped (smaller to send; no statement changes). The output always ends in
# RAISE EXCEPTION, so nothing is kept on live.
set -euo pipefail
d="$(cd "$(dirname "$0")" && pwd)"
mig="${MIGRATION_FILE:-$(ls "$d"/../../migrations/*_overseer_timecard_lock.sql)}"   # MIGRATION_FILE is for the offline negative controls only
if [ -n "${BOARD_MIGRATION_FILE:-}" ]; then bsrc="file:${BOARD_MIGRATION_FILE}"; bfile="$BOARD_MIGRATION_FILE"
elif ls "$d"/../../migrations/*_overseer_schedule_read.sql >/dev/null 2>&1; then bfile="$(ls "$d"/../../migrations/*_overseer_schedule_read.sql)"; bsrc="repo:${bfile##*/}"
else
  tmpb="$(mktemp)"; git -C "$d" show "origin/claude/overseer-schedule-view:supabase/migrations/20261204011000_overseer_schedule_read.sql" > "$tmpb"
  bfile="$tmpb"; bsrc="origin/claude/overseer-schedule-view@$(git -C "$d" rev-parse --short origin/claude/overseer-schedule-view):20261204011000_overseer_schedule_read.sql"
fi
for f in "$mig" "$bfile"; do if grep -q -E '\$mig\$|\$bm\$|\$proof\$' "$f"; then echo "a migration contains one of the proof's dollar-quote delimiters" >&2; exit 1; fi; done
out="${1:-/dev/stdout}"
python3 - "$d/01_proof.sql.in" "$mig" "$bfile" "$out" <<'PY'
import sys, re, hashlib
tpl, mig, bmig, out = sys.argv[1:5]
def clean(path):
    m = open(path).read()
    m = "\n".join(l for l in m.split("\n") if not l.lstrip().startswith("--"))
    return re.sub(r"\n{3,}", "\n\n", m)
t = open(tpl).read()
assert t.count("@@MIGRATION@@") == 1 and t.count("@@BOARD_MIGRATION@@") == 1
m1, m2 = clean(mig), clean(bmig)
open(out, "w").write(t.replace("@@MIGRATION@@", m1).replace("@@BOARD_MIGRATION@@", m2))
sys.stderr.write("md5(migration under test, as inlined)   = %s\n" % hashlib.md5(m1.encode()).hexdigest())
sys.stderr.write("md5(#1395 board migration, as inlined)  = %s\n" % hashlib.md5(m2.encode()).hexdigest())
PY
echo "board migration source: $bsrc" >&2
if [ "$out" != "/dev/stdout" ]; then echo "sha256(proof file) = $(sha256sum "$out" | cut -d' ' -f1)  bytes=$(wc -c < "$out")" >&2; fi
