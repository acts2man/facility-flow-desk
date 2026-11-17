#!/usr/bin/env bash
# Is the RETIRED scheduler token accepted or refused by each receiver? Prints HTTP status codes only, never a token.
#
#   bash scripts/ops/check-retired-cron-token.sh --expect 200   # BEFORE rotation: the old token still works (sanity)
#   bash scripts/ops/check-retired-cron-token.sh --expect 401   # AFTER rotation: it must be refused everywhere
#
# The retired value is read from git history into a shell variable (never echoed, never put on a command line: it goes
# to curl on stdin). Every request is a DRY RUN, so nothing is sent or changed even where the old token is accepted.
# `send-period-recaps` has no dry run, so it is tested only with --include-drain, and only when the recap queue is empty
# (it would otherwise send up to 3 queued recap emails).
# Not tested here: deactivate-paid-payment-links (no source in the repo, no known dry run) - see the runbook, step 3.
#
# This makes real HTTPS calls to the production functions. Run it only as part of the rollout.
set -euo pipefail
REF="ntkmjjfjlipdqxkykrtw"
EXPECT=""; DRAIN=0
while [ $# -gt 0 ]; do case "$1" in --expect) EXPECT="${2:?}"; shift 2;; --include-drain) DRAIN=1; shift;; *) echo "unknown arg $1" >&2; exit 2;; esac; done
[ "$EXPECT" = 200 ] || [ "$EXPECT" = 401 ] || { echo "usage: $0 --expect 200|401 [--include-drain]" >&2; exit 2; }

# First commit that carried the retired literal (issue-timesheet-links, 2026-07-25).
OLD="$(git show 6a82dbba:supabase/functions/issue-timesheet-links/index.ts | sed -n 's/^const CRON_TOKEN = "\([^"]*\)";$/\1/p')"
[ -n "$OLD" ] || { echo "could not read the retired token from git history" >&2; exit 2; }
CONTROL="not-the-token-$(date +%s)-xxxxxxxxxxxxxxxx"

call() { # slug, token, body-template with %s for the token  -> prints the HTTP status
  printf "$3" "$2" | curl -sS -o /dev/null -w '%{http_code}' --max-time 30 -X POST \
    -H 'Content-Type: application/json' --data-binary @- "https://$REF.supabase.co/functions/v1/$1" || echo "ERR"
}
fail=0
check() { # slug, body-template
  local c_old c_ctl; c_ctl="$(call "$1" "$CONTROL" "$2")"; c_old="$(call "$1" "$OLD" "$2")"
  local ok_ctl=PASS ok_old=PASS
  [ "$c_ctl" = 401 ] || { ok_ctl=FAIL; fail=1; }
  [ "$c_old" = "$EXPECT" ] || { ok_old=FAIL; fail=1; }
  printf '%-34s control(wrong token)=%s %s   retired token=%s %s (expected %s)\n' "$1" "$c_ctl" "$ok_ctl" "$c_old" "$ok_old" "$EXPECT"
}
DRY='{"cron_token":"%s","dry_run":true}'
check issue-timesheet-links       "$DRY"
check send-timesheet-reminders    "$DRY"
check task-reminder-sweep         "$DRY"
check send-alert-task-emails      "$DRY"
if [ "$DRAIN" = 1 ]; then check send-period-recaps '{"action":"drain","cron_token":"%s"}'; else echo "send-period-recaps                 skipped (needs --include-drain and an empty recap queue)"; fi
unset OLD
[ "$fail" = 0 ] && echo "ALL AS EXPECTED" || { echo "UNEXPECTED RESULT - see above"; exit 1; }
