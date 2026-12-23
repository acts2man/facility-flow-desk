#!/usr/bin/env bash
# Builds the one rolled-back live batch: migration text, then the checks (which always RAISE, so nothing is kept).
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"; REPO="$(cd "$DIR/../../.." && pwd)"
{ echo "begin;"; cat "$REPO"/supabase/migrations/*_security_records_and_logging.sql; cat "$DIR/01_checks.sql"; echo "rollback;"; } > "${1:-/dev/stdout}"
