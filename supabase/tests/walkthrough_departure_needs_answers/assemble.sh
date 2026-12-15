#!/usr/bin/env bash
# Builds the one batch to run on live: migration text first, then the rolled-back proof block.
set -euo pipefail
d="$(cd "$(dirname "$0")" && pwd)"
cat "$d/../../migrations/20261215041000_walkthrough_departure_needs_answers.sql" "$d/01_rollback_test.sql"
