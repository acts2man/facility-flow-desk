#!/usr/bin/env bash
# Prints one batch: the migration, then the proof. Paste or pipe it into a single SQL call; it always rolls back.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
cat "$here/../../migrations/20261215181000_lead_carry_over_at_conversion.sql"
echo
cat "$here/01_rollback_test.sql"
