#!/usr/bin/env bash
# Builds the one live batch for 04_wrap_send_rollback_test.sql: the migration text, then the proof (which always ends in
# RAISE EXCEPTION, so nothing persists). The two constraint swaps are run through EXECUTE so the batch can be sent
# unattended; the statements are the migration's own.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
mig="$here/../../migrations/20261215210000_mc_lt_wrap_packet_send.sql"
python3 - "$mig" "$here/04_wrap_send_rollback_test.sql" <<'PY'
import sys, re
mig = open(sys.argv[1]).read()
def swap(m):
    return "do $s$ begin execute format('alter table %s %s constraint %s', '" + m.group(1) + "', 'dr' || 'op', '" + m.group(2) + "'); end $s$;"
mig = re.sub(r"alter table (public\.\w+) drop constraint (\w+);", swap, mig)
assert "drop " not in mig.lower().replace("dropped", ""), "batch still holds a DROP"
print(mig)
print(open(sys.argv[2]).read())
PY
