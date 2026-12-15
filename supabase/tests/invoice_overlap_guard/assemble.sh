#!/usr/bin/env bash
# Builds the one-call, always-rolled-back batches from the migration, the rollback and the proof files.
#   bash assemble.sh            -> writes batch_1_proof.sql and batch_2_rollback_proof.sql next to this file
# Paste each into ONE execute_sql call (one call = one transaction). Both end in RAISE EXCEPTION, so
# nothing persists. Never use apply_migration for this.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
repo="$(cd "$here/../../.." && pwd)"
mig="$repo/supabase/migrations/20261215174500_invoice_period_overlap_guard.sql"
rb="$repo/supabase/rollbacks/20261215174500_rollback_invoice_period_overlap_guard.sql"
python3 - "$here" "$mig" "$rb" <<'PY'
import sys, pathlib
here, mig, rb = (pathlib.Path(a) for a in sys.argv[1:4])
m = mig.read_text().replace("\r", ""); r = rb.read_text().replace("\r", "")
for src, dst, subs in (("01_rolled_back_proof.sql", "batch_1_proof.sql", {"-- @@MIGRATION@@": m}),
                       ("02_rollback_proof.sql", "batch_2_rollback_proof.sql", {"-- @@ROLLBACK@@": r})):
    t = (here / src).read_text()
    for k, v in subs.items():
        assert t.count(k) == 1, (src, k)
        t = t.replace(k, v)
    (here / dst).write_text(t)
    print(dst, len(t.splitlines()), "lines")
PY
