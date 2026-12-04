#!/usr/bin/env bash
# Builds the LIVE rolled-back proof for 20261204019000_overseer_timecard_function_gate.sql with the migration text and its three guard
# blocks inlined, and prints the fingerprints a second reader needs to confirm it is the same text.
#   assemble_proof.sh OUT.sql
# The migration is inlined from its first "create or replace function" on (the header prose is dropped). Comment lines INSIDE the function
# bodies are kept on purpose: they are part of the body, and the proof compares the body with the md5 read from live. The output always
# ends in RAISE EXCEPTION, so nothing is kept on live. MIGRATION_FILE overrides the migration (offline negative controls only).
set -euo pipefail
d="$(cd "$(dirname "$0")" && pwd)"
mig="${MIGRATION_FILE:-$(ls "$d"/../../migrations/*_overseer_timecard_function_gate.sql)}"
grep -q -E '\$mig\$|\$g1\$|\$g2\$|\$g3\$|\$proof\$|\$d\$' "$mig" && { echo "the migration contains one of the proof's dollar-quote delimiters" >&2; exit 1; }
out="${1:-/dev/stdout}"
python3 - "$d/01_proof.sql.in" "$mig" "$out" <<'PY'
import sys, re, hashlib
tpl, mig, out = sys.argv[1:4]
m = open(mig).read()
body = m[m.index("create or replace function"):]
BLOCK = re.compile(r"^[ \t]*-- guard begin (\w+)\n.*?^[ \t]*-- guard end \1\n", re.S | re.M)
g = {x.group(1): x.group(0) for x in BLOCK.finditer(body)}
want = ["check_mismatched_timesheet_links", "check_missing_timesheet_links", "check_pay_period_coverage"]
if "--allow-unguarded" not in sys.argv:
    pass
t = open(tpl).read()
for ph in ("@@MIGRATION@@", "@@GUARD_MISMATCHED@@", "@@GUARD_MISSING@@", "@@GUARD_COVERAGE@@"):
    assert t.count(ph) == 1, ph
# a negative-control migration may have no guard blocks (a deliberately wrong change); the proof must then say FAIL, so use a marker that never occurs
def guard(name): return g.get(name, "-- no guard block for %s in this migration text\n" % name)
t = t.replace("@@MIGRATION@@", body).replace("@@GUARD_MISMATCHED@@", guard(want[0])).replace("@@GUARD_MISSING@@", guard(want[1])).replace("@@GUARD_COVERAGE@@", guard(want[2]))
open(out, "w").write(t)
sys.stderr.write("md5(migration text as inlined) = %s\n" % hashlib.md5(body.encode()).hexdigest())
for n in want: sys.stderr.write("guard block %-34s %4d bytes, md5 %s\n" % (n, len(guard(n)), hashlib.md5(guard(n).encode()).hexdigest()))
PY
if [ "$out" != "/dev/stdout" ]; then echo "sha256(proof file) = $(sha256sum "$out" | cut -d' ' -f1)  bytes=$(wc -c < "$out")" >&2; fi
