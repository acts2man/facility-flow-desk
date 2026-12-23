#!/usr/bin/env bash
# Prints the one batch to run on live: migration text, then the proof block.
here="$(cd "$(dirname "$0")" && pwd)"
cat "$here/../../migrations/20261216050500_correct_move_in_before_activation.sql" "$here/01_checks.sql"
