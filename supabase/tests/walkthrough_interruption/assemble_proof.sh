#!/usr/bin/env bash
# Assemble the rolled-back LIVE proof batch: the template + PR #1422's migration + this PR's migration + the rollback, with md5 / byte counts.
#   ./assemble_proof.sh [out.sql]      (default: ./WALKTHROUGH_PAUSE_STOP_PROOF_BATCH.sql, not committed)
# The batch is BUILT here and NOT run. A reviewer runs it once (it always ends in RAISE EXCEPTION, so nothing persists).
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
MIG1="${PR1422_MIGRATION_FILE:-$REPO/supabase/migrations/20261207002800_overseer_task_extension_requests.sql}"
MIG="${MIGRATION_FILE:-$REPO/supabase/migrations/20261207043500_walkthrough_pause_stop.sql}"
RB="${ROLLBACK_FILE:-$REPO/supabase/rollbacks/20261207043500_rollback_walkthrough_pause_stop.sql}"
OUT="${1:-$HERE/WALKTHROUGH_PAUSE_STOP_PROOF_BATCH.sql}"
python3 -I - "$HERE/05_live_rollback_proof.template.sql" "$MIG1" "$MIG" "$RB" "$OUT" <<'PY'
import hashlib, sys
tpl, mig1, mig, rb, out = sys.argv[1:6]
t = open(tpl, encoding='utf-8').read()
a = open(mig1, 'rb').read(); m = open(mig, 'rb').read(); r = open(rb, 'rb').read()
for name, b in (('pr1422 migration', a), ('migration', m), ('rollback', r)):
    s = b.decode('utf-8')
    for bad in ('$m1$', '$mig$', '$rb$', '$batch$'):
        assert bad not in s, f'{name} contains {bad}'
t = (t.replace('@@MIG1_MD5@@', hashlib.md5(a).hexdigest()).replace('@@MIG1_LEN@@', str(len(a)))
       .replace('@@MIG_MD5@@', hashlib.md5(m).hexdigest()).replace('@@MIG_LEN@@', str(len(m)))
       .replace('@@RB_MD5@@', hashlib.md5(r).hexdigest()).replace('@@RB_LEN@@', str(len(r)))
       .replace('@@MIG1@@', a.decode('utf-8')).replace('@@MIG@@', m.decode('utf-8')).replace('@@RB@@', r.decode('utf-8')))
assert '@@' not in t
open(out, 'w', encoding='utf-8').write(t)
print(out, len(t.encode()), 'bytes; #1422 migration md5', hashlib.md5(a).hexdigest(), len(a), 'bytes; migration md5', hashlib.md5(m).hexdigest(), len(m), 'bytes; rollback md5', hashlib.md5(r).hexdigest(), len(r), 'bytes')
PY
