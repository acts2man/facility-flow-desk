#!/usr/bin/env bash
# One rolled-back batch: probe head + the migration + probe tail. Paste into one execute_sql call; it always ends in RAISE.
set -euo pipefail
d="$(cd "$(dirname "$0")" && pwd)"
cat "$d/00_head.sql" "$d/../../migrations/20261215065000_private_bucket_role_rules_home_admin_overseer.sql" "$d/02_tail.sql"
