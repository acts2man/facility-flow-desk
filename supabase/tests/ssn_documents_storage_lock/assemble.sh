#!/usr/bin/env bash
# Builds the one rolled-back live batch: begin; <migration>; <checks, ending in RAISE>; rollback;
# Usage: bash assemble.sh > /tmp/ssn_lock_proof.sql
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
echo "begin;"
cat "$here/../../migrations/20261216003000_ssn_documents_storage_lock.sql" | grep -v '^notify ' | grep -vi '^drop \(policy\|trigger\) if exists'  # neither exists on live yet
cat "$here/02_checks.sql"
echo "rollback;"
