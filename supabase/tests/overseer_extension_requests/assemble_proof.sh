#!/usr/bin/env bash
# Assemble the rolled-back proof batch: the template + the migration text + the rollback text + their md5 / byte counts.
#   ./assemble_proof.sh [out.sql]      (default: ./PR1422_PROOF_BATCH.sql, not committed)
set -euo pipefail
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO="$(cd "$HERE/../../.." && pwd)"
MIG="${MIGRATION_FILE:-$REPO/supabase/migrations/20261207002800_overseer_task_extension_requests.sql}"
RB="${ROLLBACK_FILE:-$REPO/supabase/rollbacks/20261207002800_rollback_overseer_task_extension_requests.sql}"
OUT="${1:-$HERE/PR1422_PROOF_BATCH.sql}"
python3 -I - "$HERE/05_live_rollback_proof.template.sql" "$MIG" "$RB" "$OUT" <<'PY'
import hashlib, sys
tpl, mig, rb, out = sys.argv[1:5]
t = open(tpl, encoding='utf-8').read()
m = open(mig, 'rb').read(); r = open(rb, 'rb').read()
for name, b in (('migration', m), ('rollback', r)):
    s = b.decode('utf-8')
    for bad in ('$mig$', '$rb$', '$batch$'):
        assert bad not in s, f'{name} contains {bad}'
t = (t.replace('@@MIG_MD5@@', hashlib.md5(m).hexdigest()).replace('@@MIG_LEN@@', str(len(m)))
       .replace('@@RB_MD5@@', hashlib.md5(r).hexdigest()).replace('@@RB_LEN@@', str(len(r)))
       .replace('@@MIG@@', m.decode('utf-8')).replace('@@RB@@', r.decode('utf-8')))
assert '@@' not in t
open(out, 'w', encoding='utf-8').write(t)
print(out, len(t.encode()), 'bytes; migration md5', hashlib.md5(m).hexdigest(), len(m), 'bytes; rollback md5', hashlib.md5(r).hexdigest(), len(r), 'bytes')
PY
