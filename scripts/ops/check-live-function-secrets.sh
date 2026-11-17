#!/usr/bin/env bash
# What does each DEPLOYED edge function do with the scheduler token? Prints booleans only, never source or secrets.
#
#   bash scripts/ops/check-live-function-secrets.sh                 # the eight token receivers
#   bash scripts/ops/check-live-function-secrets.sh deactivate-paid-payment-links   # just one
#
# Downloads each function's live source into a throw-away directory (deleted on exit), analyses it in memory and prints
# one line per function. The retired token is read from git history into memory only, to test whether the live code still
# contains it. Nothing from the source is printed. Needs the Supabase CLI, logged in (`supabase login`).
#
#   env CRON_TOKEN  = reads Deno.env.get("CRON_TOKEN")                         (what we want)
#   env TIMESHEET   = reads Deno.env.get("TIMESHEET_CRON_TOKEN")                (the fallback secret)
#   literal         = an opaque value assigned beside a cron-token name         (must be NO)
#   retired         = the retired token appears anywhere in the live source     (must be NO after the deploy)
#   long-strings    = count of long opaque quoted strings (a hint for other hard-coded secrets; review if > 0)
set -euo pipefail
REF="ntkmjjfjlipdqxkykrtw"
command -v supabase >/dev/null || { echo "Supabase CLI not found (install it and run 'supabase login')" >&2; exit 2; }
if [ $# -gt 0 ]; then SLUGS=("$@"); else
  SLUGS=(issue-timesheet-links send-timesheet-reminders send-period-recaps task-reminder-sweep send-alert-task-emails send-accounting-exceptions-digest deactivate-paid-payment-links send-payout-check-list)
fi
WORK="$(mktemp -d)"; trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/supabase"; printf 'project_id = "live-audit"\n' > "$WORK/supabase/config.toml"
OLD_FILE="$WORK/.old"   # retired token, readable only by this process, removed on exit
git show 6a82dbba:supabase/functions/issue-timesheet-links/index.ts 2>/dev/null | sed -n 's/^const CRON_TOKEN = "\([^"]*\)";$/\1/p' > "$OLD_FILE"; chmod 600 "$OLD_FILE"

printf '%-36s %-9s %-9s %-8s %-8s %-12s %s\n' function envCRON envTIMESHEET literal retired long-strings verdict
bad=0
for slug in "${SLUGS[@]}"; do
  if ! (cd "$WORK" && supabase functions download "$slug" --project-ref "$REF" --use-api >/dev/null 2>&1); then
    printf '%-36s %s\n' "$slug" "NOT DEPLOYED or download failed"; continue
  fi
  python3 -I - "$WORK/supabase/functions/$slug" "$OLD_FILE" "$slug" <<'PY' || bad=1
import sys, os, re
root, oldfile, slug = sys.argv[1:4]
old = open(oldfile).read().strip()
text = ""
for d, _, fs in os.walk(root):
    for f in fs:
        if re.search(r"\.(ts|js|mjs|json|toml)$", f):
            text += open(os.path.join(d, f), errors="ignore").read() + "\n"
LIT = r"[A-Za-z0-9._~+/=-]{20,}"
env_cron = bool(re.search(r"""Deno\.env\.get\(\s*["']CRON_TOKEN["']\s*\)""", text))
env_ts   = bool(re.search(r"""Deno\.env\.get\(\s*["']TIMESHEET_CRON_TOKEN["']\s*\)""", text))
literal  = any(re.search(p, text, re.I) for p in [
    rf"""cron[_-]?token["']?\s*[:=,]\s*\\?["']{LIT}\\?["']""",
    rf"""cron[_-]?token["']\)\s*\?\?\s*["']{LIT}["']""",
    rf"""create_secret\(\s*'{LIT}'\s*,\s*'[a-z_]*cron[_-]?token'""",
    r"tsk_[0-9a-f]{12,}"])
retired  = bool(old) and old in text
longs    = len(re.findall(r"""["'][A-Za-z0-9_\-]{40,}["']""", text))
ok = env_cron and not literal and not retired
yn = lambda b: "yes" if b else "no"
print(f"{slug:<36} {yn(env_cron):<9} {yn(env_ts):<9} {yn(literal):<8} {yn(retired):<8} {longs:<12} {'PASS' if ok else 'FAIL - fix before rotating'}")
sys.exit(0 if ok else 1)
PY
done
[ "$bad" = 0 ] && echo "ALL LISTED FUNCTIONS READ CRON_TOKEN FROM THE ENVIRONMENT WITH NO LITERAL" || echo "AT LEAST ONE FUNCTION NEEDS ATTENTION (see FAIL lines)"
exit "$bad"
