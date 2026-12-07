#!/usr/bin/env bash
# Build the PREREQUISITE database for the walkthrough pause / stop proof on a throwaway PostgreSQL cluster. Sourced, not run.
#   source build_base.sh; wi_start <workdir> <port>; wi_build_base      (leaves database `base`, used as a template)
# Nothing here touches live. Every migration is the REAL committed file; functions that live in no committed migration are not needed.
# Order: roles + Supabase default privileges -> fixture of PR #1422 (task / system_alert / user_profile ...) -> shim 2 -> Slice 1 core ->
#   S1 rules -> force_urgent -> the visit migration -> real helper functions cut out of their migrations -> live-only helpers ->
#   policies -> live triggers -> PR #1422's migration (the recipients function lives there).
set -euo pipefail
WI_REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
WI_T="$WI_REPO/supabase/tests/walkthrough_interruption"
WI_X="$WI_REPO/supabase/tests/overseer_extension_requests"   # PR #1422's fixture and helpers (stacked branch)
WI_M="$WI_REPO/supabase/migrations"

wi_start() {
  WI_WORK="$1"; WI_PORT="$2"
  for d in /usr/lib/postgresql/*/bin; do [ -x "$d/initdb" ] && PATH="$d:$PATH"; done; export PATH
  initdb -U postgres -A trust -E UTF8 --locale=C -D "$WI_WORK/data" >/dev/null
  mkdir -p "$WI_WORK/run"
  pg_ctl -D "$WI_WORK/data" -o "-k $WI_WORK/run -p $WI_PORT -c listen_addresses='' -c fsync=off -c synchronous_commit=off -c full_page_writes=off" -l "$WI_WORK/data/log" start >/dev/null
  sleep 2
}
wi_stop() { pg_ctl -D "$WI_WORK/data" stop -m immediate >/dev/null 2>&1 || true; }
# psql against database $1 (default base): wi_psql [db] args...
wi_psql() { local db="$1"; shift; psql -h "$WI_WORK/run" -p "$WI_PORT" -U postgres -d "$db" -v ON_ERROR_STOP=1 "$@"; }

wi_die() { echo "BASE BUILD FAILED: $*" >&2; exit 2; }
wi_extract() {  # file function  -> applies the real function body
  local body; body="$(python3 -I "$WI_X/extract_fn.py" "$WI_M/$1" "$2")" || wi_die "could not extract $2 from $1"
  printf '%s\n' "$body" | wi_psql base -q -f - >/dev/null || wi_die "applying $2 from $1"
}
wi_apply() { wi_psql base -q -f "$1" >/dev/null || wi_die "applying $1"; }

wi_build_base() {
  psql -h "$WI_WORK/run" -p "$WI_PORT" -U postgres -d postgres -q -c 'create database base' >/dev/null || wi_die "create database"
  wi_apply "$WI_T/00a_shim_before.sql"
  wi_apply "$WI_X/01_fixture.sql"
  wi_apply "$WI_T/00b_shim_after.sql"
  wi_apply "$WI_M/20261203040000_overseer_portal_core.sql"
  wi_apply "$WI_M/20261203180000_overseer_rules.sql"
  wi_apply "$WI_M/20261203161000_walkthrough_item_force_urgent.sql"
  wi_apply "$WI_M/20261203183000_walkthrough_visit.sql"
  local spec
  for spec in \
    "20260901214902_collections_rls_honor_additional_roles_v2.sql public._has_functional_role" \
    "20261203155500_overseer_lock_fail_closed.sql public.overseer_lock_applies" \
    "20261117180100_recurring_tasks.sql public.can_manage_recurring_tasks" \
    "20261117180100_recurring_tasks.sql public.task_recurring_task_guard" \
    "20261117180100_recurring_tasks.sql public.is_work_day" \
    "20261117180100_recurring_tasks.sql public.add_work_days" \
    "20261203181000_mar_check.sql public.task_mar_check_item_guard" \
    "20260909120001_task_ack_reassign_department.sql public.task_reassignment_request_touch" \
    "20261023160843_weekly_insurance_check_checklist_pcp.sql public.weekly_insurance_platform_owner" \
    "20261109171449_effective_actor_identity_mapping.sql public.effective_actor_uuid"; do
    set -- $spec; wi_extract "$1" "$2"
  done
  wi_apply "$WI_X/01c_live_only_functions.sql"
  wi_apply "$WI_X/01b_grants_and_policies.sql"
  # the live triggers on task (the first block of PR #1422's seed file, up to its DO block, which seeds data we do not want).
  # Slice 1 core already creates trg_task_walkthrough_item_guard for real, so that statement is left out here.
  sed -e '/^do \$\$/,$d' -e '/create trigger trg_task_walkthrough_item_guard/,/execute function/d' "$WI_X/02_triggers_and_seed.sql" \
    | wi_psql base -q -f - >/dev/null || wi_die "live triggers on task"
  # WI_SKIP_1422=1 leaves PR #1422's migration OUT (no current caller: #1422 is deployed on live, so the live-batch rehearsal keeps it IN)
  [ "${WI_SKIP_1422:-}" = 1 ] || wi_apply "$WI_M/20261207002800_overseer_task_extension_requests.sql"
}
