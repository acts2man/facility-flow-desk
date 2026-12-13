#!/usr/bin/env bash
# Builds the one rolled-back batch: probe head + the migration text + probe tail. Paste into one execute_sql call; it always ends in RAISE.
set -euo pipefail
d="$(cd "$(dirname "$0")" && pwd)"
cat "$d/00_head.sql" "$d/../../migrations/20261212194750_care_home_task_photo_add_helper.sql" "$d/02_tail.sql"
