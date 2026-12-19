#!/usr/bin/env bash
# Re-checks the hardening manifest (files/ and patches/) and the preserved PR #999 14-file manifest.
# The 14-file check applies to a tree where those 14 files are at their final paths (after the owner applied #999);
# pass --skip-baseline to check only this proposal.
set -u
cd "$(dirname "$0")"
status=0
sha256sum -c MANIFEST.sha256 --quiet && echo "hardening manifest: OK ($(wc -l < MANIFEST.sha256) entries)" || { echo "hardening manifest: MISMATCH"; status=1; }
if [ "${1:-}" != "--skip-baseline" ]; then
  (cd .. && sha256sum -c phase0-hardening-proposal/baseline-14-manifest.sha256 --quiet) \
    && echo "baseline 14 files: OK (unchanged, as published in PR #999)" \
    || echo "baseline 14 files: differs (expected until #999's files are applied, and for the 3 files this proposal modifies)"
fi
exit $status
