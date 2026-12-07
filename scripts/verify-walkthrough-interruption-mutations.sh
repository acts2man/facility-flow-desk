#!/usr/bin/env bash
# Mutation check for the walkthrough pause / stop proof: each mutation removes or changes ONE guard in a copy of the migration;
# the proof (supabase/tests/walkthrough_interruption/01_proof.sql) must then FAIL. A mutation the proof does not catch is printed as SURVIVED
# and the script exits non-zero. Nothing here touches live.
#   ./scripts/verify-walkthrough-interruption-mutations.sh [only-this-id]
set -uo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
MIG="$(ls "$REPO"/supabase/migrations/*_walkthrough_pause_stop.sql | head -1)"
WORK="$(mktemp -d /tmp/wi_mut.XXXXXX)"; chmod 755 "$WORK"
trap 'rm -rf "$WORK"' EXIT
ONLY="${1:-}"
python3 - "$MIG" "$WORK" "$ONLY" <<'PY'
import sys, re, json
mig, work, only = sys.argv[1], sys.argv[2], sys.argv[3]
text = open(mig, encoding="utf-8").read()
# (id, description, old, new)  -- each `old` must occur exactly once
M = [
 ("cap_removed", "pause time is no longer capped at 60 minutes (excused = pause)",
  "v_exc := least(v_pause, public.walkthrough_visit__pause_cap_us());", "v_exc := v_pause;"),
 ("cap_61", "the cap is 61 minutes, not 60",
  "select 3600000000::bigint", "select 3660000000::bigint"),
 ("stop_not_removed", "a stop is not taken out of active time",
  "return query select v_wall, v_stop, v_pause, v_exc, greatest(v_wall - v_stop - v_exc, 0);", "return query select v_wall, v_stop, v_pause, v_exc, greatest(v_wall - v_exc, 0);"),
 ("pause_not_removed", "a pause is not taken out of active time",
  "greatest(v_wall - v_stop - v_exc, 0)", "greatest(v_wall - v_stop, 0)"),
 ("stop_capped_too", "a stop is capped like a pause",
  "greatest(v_wall - v_stop - v_exc, 0)", "greatest(v_wall - least(v_stop, 3600000000) - v_exc, 0)"),
 ("late_uses_arrival", "late check-out is judged against the first arrival, not the current sitting",
  "public.walkthrough_visit__pacific_date(public.walkthrough_visit__sitting_start(v.id));\n  if v.enforce and v_over and not v_late then",
  "public.walkthrough_visit__pacific_date(v.arrival_at);\n  if v.enforce and v_over and not v_late then"),
 ("departure_not_blocked", "check-out is allowed while a pause or stop is open",
  "  if public.walkthrough_interruption__blocks(new.id) then\n    raise exception 'Resume your walkthrough before you check out.'", "  if false then\n    raise exception 'Resume your walkthrough before you check out.'"),
 ("step_not_blocked", "visit_step_mark works while interrupted",
  "  if public.walkthrough_interruption__blocks(w.id) then\n    -- one code for both", "  if false then\n    -- one code for both"),
 ("step_msg_stop_says_resume", "during a STOP the step refusal still says 'Resume it first'",
  "then 'You stopped this visit. Finish it from your make-up task.'", "then 'Your walkthrough is paused. Resume it first.'"),
 ("step_msg_pause_says_stop", "during a PAUSE the step refusal says the stop sentence",
  "else 'Your walkthrough is paused. Resume it first.' end);", "else 'You stopped this visit. Finish it from your make-up task.' end);"),
 ("step_msg_kind_flipped", "the step refusal picks its sentence from the wrong kind",
  "i.ended_at is null and i.kind = 'stop')\n           then 'You stopped", "i.ended_at is null and i.kind = 'pause')\n           then 'You stopped"),
 ("answer_not_blocked", "answers can change while interrupted",
  "  if public.walkthrough_interruption__blocks(new.walkthrough_id) then\n    raise exception 'Your walkthrough is paused.", "  if false then\n    raise exception 'Your walkthrough is paused."),
 ("answer_trigger_dropped", "the answer guard trigger is never created",
  "create trigger trg_walkthrough_answer_interruption_guard before insert or update on public.walkthrough_answer\n  for each row execute function public.walkthrough_answer__interruption_guard();", "select 1;"),
 ("blocks_ignores_switch", "an open pause blocks even when the switch is off",
  "select public.walkthrough_visit__enforce()\n     and exists", "select true\n     and exists"),
 ("blocks_ignores_snapshot", "an open pause blocks a visit taken with enforce = false",
  "where i.walkthrough_id = p_walkthrough_id and i.ended_at is null and v.enforce)", "where i.walkthrough_id = p_walkthrough_id and i.ended_at is null)"),
 ("owner_check_removed", "visit_interrupt does not check the owner",
  "begin\n  w := public.walkthrough_visit__owned(p_walkthrough_id, true);\n  if w.is_practice then return jsonb_build_object('ok', true, 'practice', true); end if;\n  if w.status = 'cancelled' then return jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'This walkthrough was cancelled.'); end if;\n  if w.status = 'submitted' then return jsonb_build_object('ok', false, 'code', 'already_submitted', 'error', 'This walkthrough is already submitted.'); end if;\n  if not public.walkthrough_visit__enforce() then\n    return jsonb_build_object('ok', false, 'code', 'not_available', 'error', 'Pause and stop are not available yet.');\n  end if;\n  if w.arrival_at is null",
  "begin\n  select * into w from public.walkthrough where id = p_walkthrough_id;\n  if w.is_practice then return jsonb_build_object('ok', true, 'practice', true); end if;\n  if w.status = 'cancelled' then return jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'This walkthrough was cancelled.'); end if;\n  if w.status = 'submitted' then return jsonb_build_object('ok', false, 'code', 'already_submitted', 'error', 'This walkthrough is already submitted.'); end if;\n  if not public.walkthrough_visit__enforce() then\n    return jsonb_build_object('ok', false, 'code', 'not_available', 'error', 'Pause and stop are not available yet.');\n  end if;\n  if w.arrival_at is null"),
 ("practice_writes", "practice is not a no-op for interrupt",
  "  w := public.walkthrough_visit__owned(p_walkthrough_id, true);\n  if w.is_practice then return jsonb_build_object('ok', true, 'practice', true); end if;\n  if w.status = 'cancelled' then return jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'This walkthrough was cancelled.'); end if;\n  if w.status = 'submitted' then return jsonb_build_object('ok', false, 'code', 'already_submitted', 'error', 'This walkthrough is already submitted.'); end if;\n  if not public.walkthrough_visit__enforce() then\n    return jsonb_build_object('ok', false, 'code', 'not_available', 'error', 'Pause and stop are not available yet.');\n  end if;\n  if w.arrival_at is null",
  "  w := public.walkthrough_visit__owned(p_walkthrough_id, true);\n  if w.is_practice and false then return jsonb_build_object('ok', true, 'practice', true); end if;\n  if w.status = 'cancelled' then return jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'This walkthrough was cancelled.'); end if;\n  if w.status = 'submitted' then return jsonb_build_object('ok', false, 'code', 'already_submitted', 'error', 'This walkthrough is already submitted.'); end if;\n  if not public.walkthrough_visit__enforce() then\n    return jsonb_build_object('ok', false, 'code', 'not_available', 'error', 'Pause and stop are not available yet.');\n  end if;\n  if w.arrival_at is null"),
 ("enforce_snapshot_ignored", "visit_interrupt ignores the visit's enforce snapshot",
  "  if not v.enforce then\n    return jsonb_build_object('ok', false, 'code', 'not_available', 'error', 'Pause and stop are not available for this visit.');\n  end if;\n  if v.departure_at is not null then",
  "  if v.departure_at is not null then"),
 ("switch_ignored_interrupt", "visit_interrupt works while the switch is false",
  "  if not public.walkthrough_visit__enforce() then\n    return jsonb_build_object('ok', false, 'code', 'not_available', 'error', 'Pause and stop are not available yet.');\n  end if;\n  if w.arrival_at is null", "  if w.arrival_at is null"),
 ("switch_ignored_resume", "visit_resume works while the switch is false",
  "  if not public.walkthrough_visit__enforce() then\n    return jsonb_build_object('ok', false, 'code', 'not_available', 'error', 'Pause and stop are not available yet.');\n  end if;\n  select * into v from public.walkthrough_visit where walkthrough_id = w.id for update;\n  if not found then\n    return jsonb_build_object('ok', false, 'code', 'no_visit', 'error', 'This visit has not started. Record your arrival first.');\n  end if;\n  if not v.enforce then",
  "  select * into v from public.walkthrough_visit where walkthrough_id = w.id for update;\n  if not found then\n    return jsonb_build_object('ok', false, 'code', 'no_visit', 'error', 'This visit has not started. Record your arrival first.');\n  end if;\n  if not v.enforce then"),
 ("second_stop_allowed", "a second stop is allowed",
  "if p_kind = 'stop' and exists (select 1 from public.walkthrough_visit_interruption where walkthrough_id = w.id and kind = 'stop') then", "if p_kind = 'stop' and false then"),
 ("stop_index_dropped", "no unique index on one stop per walkthrough",
  "create unique index if not exists walkthrough_visit_interruption_one_stop\n  on public.walkthrough_visit_interruption (walkthrough_id) where kind = 'stop';", "select 1;"),
 ("open_pause_index_dropped", "no unique index on one open pause per visit",
  "create unique index if not exists walkthrough_visit_interruption_one_open_pause\n  on public.walkthrough_visit_interruption (visit_id) where kind = 'pause' and ended_at is null;", "select 1;"),
 ("double_pause_allowed", "a pause while one is open creates a second row (the open-row check is gone)",
  "  select * into o from public.walkthrough_visit_interruption where visit_id = v.id and ended_at is null;\n  if found then\n    -- the same request again",
  "  select * into o from public.walkthrough_visit_interruption where visit_id = v.id and ended_at is null and false;\n  if found then\n    -- the same request again"),
 ("replay_always_new", "a replayed interrupt is treated as a new request",
  "if o.kind = p_kind and o.reason_code = p_reason_code and o.reason_text = v_text", "if false and o.kind = p_kind and o.reason_code = p_reason_code and o.reason_text = v_text"),
 ("reason_not_trimmed", "the stored reason is not trimmed",
  "  v_text := public.walkthrough_visit__trim(p_reason_text);\n  v_problem := public.walkthrough_visit__reason_problem(p_reason_code, v_text);\n  if v_problem is not null then\n    return jsonb_build_object('ok', false, 'code', v_problem,", "  v_text := p_reason_text;\n  v_problem := public.walkthrough_visit__reason_problem(p_reason_code, v_text);\n  if v_problem is not null then\n    return jsonb_build_object('ok', false, 'code', v_problem,"),
 ("junk_not_checked", "the junk check is gone",
  "when (select count(distinct c) from regexp_split_to_table(lower(public.walkthrough_visit__trim(p_text)), '') as c\n           where c !~ ('[\\s' || chr(160) || ']')) < 4 then 'reason_junk'", "when false then 'reason_junk'"),
 ("junk_threshold_3", "junk threshold is 3 distinct characters",
  ") < 4 then 'reason_junk'", ") < 3 then 'reason_junk'"),
 ("min_len_19", "minimum reason length is 19",
  "when char_length(public.walkthrough_visit__trim(p_text)) < 20 then 'reason_too_short'", "when char_length(public.walkthrough_visit__trim(p_text)) < 19 then 'reason_too_short'"),
 ("max_len_501", "maximum reason length is 501",
  "when char_length(public.walkthrough_visit__trim(p_text)) > 500 then 'reason_too_long'", "when char_length(public.walkthrough_visit__trim(p_text)) > 501 then 'reason_too_long'"),
 ("trim_ignored_in_length", "length is counted on the untrimmed text",
  "when char_length(public.walkthrough_visit__trim(p_text)) < 20 then 'reason_too_short'", "when char_length(p_text) < 20 then 'reason_too_short'"),
 ("evidence_both_ok", "a photo AND a reason are both accepted",
  "select (p_photo is not null and p_skip is null)\n      or (p_photo is null and p_skip is not null", "select (p_photo is not null)\n      or (p_photo is null and p_skip is not null"),
 ("evidence_neither_ok", "neither a photo nor a reason is accepted",
  "select (p_photo is not null and p_skip is null)\n      or (p_photo is null and p_skip is not null\n          and char_length(public.walkthrough_visit__trim(p_skip)) >= 10 and char_length(p_skip) <= 500)",
  "select (p_photo is not null and p_skip is null)\n      or (p_photo is null and (p_skip is null or char_length(public.walkthrough_visit__trim(p_skip)) >= 10) and char_length(coalesce(p_skip, '')) <= 500)"),
 ("skip_min_9", "the skip reason minimum is 9",
  "char_length(public.walkthrough_visit__trim(p_skip)) >= 10", "char_length(public.walkthrough_visit__trim(p_skip)) >= 9"),
 ("photo_path_unchecked", "a photo path under another walkthrough is accepted",
  "  if p_photo_path is not null and not public.overseer__photo_ok(p_photo_path, w.id) then\n    return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'The photo is missing or not valid.');\n  end if;\n\n  select * into o from public.walkthrough_visit_interruption where visit_id = v.id and ended_at is null;\n  if found then\n    -- the same request again",
  "  select * into o from public.walkthrough_visit_interruption where visit_id = v.id and ended_at is null;\n  if found then\n    -- the same request again"),
 ("makeup_due_today", "make-up task is due today instead of the next work day",
  "v_due := public.add_work_days(public.overseer__today(), 1);", "v_due := public.overseer__today();"),
 ("makeup_wrong_assignee", "make-up task is assigned to the actor's mapped id instead of the overseer",
  "v_due, w.overseer_id, v_actor, 'normal', 'auto', 'pending', w.facility_id, 'walkthrough', w.id)", "v_due, v_actor, v_actor, 'normal', 'auto', 'pending', w.facility_id, 'walkthrough', w.id)"),
 ("makeup_guard_off", "the make-up task guard does nothing for signed-in users",
  "  if current_user not in ('authenticated', 'anon') then return coalesce(new, old); end if;\n  if tg_op in ('INSERT', 'DELETE')", "  if true then return coalesce(new, old); end if;\n  if tg_op in ('INSERT', 'DELETE')"),
 ("makeup_guard_no_due_date", "the make-up task guard does not watch the due date",
  "or new.status is distinct from old.status or new.due_date is distinct from old.due_date\n     or new.assigned_to", "or new.status is distinct from old.status\n     or new.assigned_to"),
 ("makeup_guard_no_assignee", "the make-up task guard does not watch the assignee",
  "     or new.assigned_to is distinct from old.assigned_to or new.assigned_by is distinct from old.assigned_by\n", "     or new.assigned_by is distinct from old.assigned_by\n"),
 ("makeup_guard_no_status", "the make-up task guard does not watch the status",
  "if new.task_type is distinct from old.task_type or new.status is distinct from old.status or new.due_date", "if new.task_type is distinct from old.task_type or new.due_date"),
 ("makeup_guard_no_delete", "the make-up task guard allows delete",
  "  if tg_op in ('INSERT', 'DELETE') then\n    raise exception 'Make-up walkthrough tasks are created and removed by the walkthrough only.' using errcode = '42501';\n  end if;", "  if tg_op = 'INSERT' then\n    raise exception 'Make-up walkthrough tasks are created and removed by the walkthrough only.' using errcode = '42501';\n  end if;"),
 ("makeup_guard_no_insert", "the make-up task guard allows insert",
  "  if tg_op in ('INSERT', 'DELETE') then\n    raise exception 'Make-up walkthrough tasks are created and removed by the walkthrough only.' using errcode = '42501';\n  end if;", "  if tg_op = 'DELETE' then\n    raise exception 'Make-up walkthrough tasks are created and removed by the walkthrough only.' using errcode = '42501';\n  end if;"),
 ("makeup_not_closed_on_submit", "submit does not close the make-up task",
  "when (old.status is distinct from new.status and new.status in ('submitted', 'cancelled'))", "when (old.status is distinct from new.status and new.status in ('cancelled'))"),
 ("makeup_not_closed_on_cancel", "admin cancel does not close the make-up task",
  "when (old.status is distinct from new.status and new.status in ('submitted', 'cancelled'))", "when (old.status is distinct from new.status and new.status in ('submitted'))"),
 ("close_no_note", "the closing note is empty",
  "update public.task set status = v_status, review_note = v_note,", "update public.task set status = v_status, review_note = null,"),
 ("cancel_closes_approved", "an admin cancel closes the task as approved",
  "v_status := case new.status when 'submitted' then 'approved' else 'cancelled' end;", "v_status := 'approved';"),
 ("alerts_promotable", "alerts are promotable to tasks",
  "'walkthrough_stopped', 'walkthrough', 'warning', p_user::text, p_facility, p_title, p_description, '/tasks', v_key,\n     'walkthrough_interruption', p_interruption_id::text, 'walkthrough_stop', 'none', false)", "'walkthrough_stopped', 'walkthrough', 'warning', p_user::text, p_facility, p_title, p_description, '/tasks', v_key,\n     'walkthrough_interruption', p_interruption_id::text, 'walkthrough_stop', 'none', true)"),
 ("alert_has_reason", "the alert description carries the reason text",
  "perform public.walkthrough_interruption__alert(v_id, r.user_id, w.facility_id,\n        'Walkthrough stopped at home #' || coalesce(v_home, '?'),\n        'A weekly walkthrough was stopped before it was finished.", "perform public.walkthrough_interruption__alert(v_id, r.user_id, w.facility_id,\n        'Walkthrough stopped at home #' || coalesce(v_home, '?'),\n        v_text || '. A weekly walkthrough was stopped before it was finished."),
 ("alert_dedupe_exists_off", "EQUIVALENT BY DESIGN: the key check is gone but the unique index + ON CONFLICT still stop a duplicate (two layers)",
  "  if exists (select 1 from public.system_alert a where a.context_key = v_key) then return false; end if;\n", "  v_n := 0;\n"),
 ("alert_dedupe_off", "the alert writer has no duplicate protection at all (no key check AND no conflict clause)",
  [("  if exists (select 1 from public.system_alert a where a.context_key = v_key) then return false; end if;\n", "  v_n := 0;\n"),
   ("  on conflict do nothing;\n  get diagnostics v_n = row_count;", "  ;\n  get diagnostics v_n = row_count;")], None),
 ("alert_conflict_clause_off", "EQUIVALENT BY DESIGN: no ON CONFLICT clause, but the key check still stops a duplicate (two layers)",
  "  on conflict do nothing;\n  get diagnostics v_n = row_count;", "  ;\n  get diagnostics v_n = row_count;"),
 ("alert_to_overseer", "the overseer herself is alerted",
  "from public.task_extension_approvers(v_task) a where a.user_id is distinct from w.overseer_id loop", "from public.task_extension_approvers(v_task) a union select w.overseer_id loop"),
 ("alert_recipients_all_deciders", "alerts go to the full decider set instead of the heads-up approvers",
  "from public.task_extension_approvers(v_task) a where a.user_id is distinct from w.overseer_id loop", "from public.task_extension_deciders(v_task) a where a.user_id is distinct from w.overseer_id loop"),
 ("no_alerts", "no alerts are written",
  "      perform public.walkthrough_interruption__alert(v_id, r.user_id, w.facility_id,", "      perform 1 where false and public.walkthrough_interruption__alert(v_id, r.user_id, w.facility_id,"),
 ("stamp_trigger_off", "the stamp trigger does not require the flag",
  "  if coalesce(current_setting('app.walkthrough_interruption_rpc', true), '') <> 'on' then", "  if false then"),
 ("started_at_from_caller", "started_at is not forced to the server clock",
  "    new.started_at := now();\n", ""),
 ("ended_row_editable", "an ended row can be edited",
  "  if old.ended_at is not null then\n    raise exception 'A pause or stop that has ended cannot be changed.' using errcode = '55000';\n  end if;", ""),
 ("actor_raw_uid", "created_by is the raw login, not the effective actor",
  "    new.created_by := public.effective_actor_uuid(auth.uid());", "    new.created_by := auth.uid();"),
 ("grant_anon_interrupt", "anon may execute visit_interrupt",
  "revoke all on function public.visit_interrupt(uuid, text, text, text, text, text) from public, anon;", "revoke all on function public.visit_interrupt(uuid, text, text, text, text, text) from public;"),
 ("grant_public_internal", "an internal function is executable by PUBLIC",
  "revoke all on function public.walkthrough_visit__time(uuid, timestamptz) from public, anon, authenticated;", ""),
 ("rls_off", "row security is off on the interruption table",
  "alter table public.walkthrough_visit_interruption enable row level security;", ""),
 ("table_granted", "authenticated gets the table",
  "revoke all on public.walkthrough_visit_interruption from public, anon, authenticated;", "grant select on public.walkthrough_visit_interruption to authenticated;"),
 ("over_uses_wall", "'over' is judged on wall time, not active time (departure trigger)",
  "  v_us := t.active_us;\n  v_over := v_us * v.home_count > (360 + v.grace_minutes * v.home_count) * 60000000;\n  v_late", "  v_us := t.wall_us;\n  v_over := v_us * v.home_count > (360 + v.grace_minutes * v.home_count) * 60000000;\n  v_late"),
 ("json_wall", "visit_get shows wall time, not active time",
  "    v_us := t.active_us;\n    v_over := v_us * v.home_count", "    v_us := t.wall_us;\n    v_over := v_us * v.home_count"),
 ("over_reason_rule_old", "over-time reason: any code with any text again (the old rule)",
  "  v_problem := public.walkthrough_visit__reason_problem(p_reason_code, v_text);\n  if v_problem is not null then\n    return jsonb_build_object('ok', false,\n      'code',", "  v_problem := case when p_reason_code = any (public.walkthrough_visit__reason_codes()) then null else 'reason_code_invalid' end;\n  if v_problem is not null then\n    return jsonb_build_object('ok', false,\n      'code',"),
 ("departure_reason_not_required", "check-out when over does not ask for a reason",
  "  if v.enforce and v_over and not v_late then", "  if false and v.enforce and v_over and not v_late then"),
 ("departure_msg_old", "the check-out refusal no longer says 'over your allowed time'",
  "Choose a reason before you check out. You are over your allowed time.", "Choose a reason before you check out."),
 ("check_constraint_off", "the visit table has no reason CHECK",
  "alter table public.walkthrough_visit add constraint walkthrough_visit_reason_rule_ck\n  check (reason_code is null or reason_code = 'forgot_to_check_out'\n         or public.walkthrough_visit__reason_problem(reason_code, reason_text) is null);", ""),
 ("stop_no_task", "a stop makes no make-up task",
  "  if p_kind = 'stop' then\n    select f.home_number into v_home", "  if p_kind = 'stop' and false then\n    select f.home_number into v_home"),
 ("resume_replay_any", "a resume replay with different evidence is accepted as a replay",
  "if found and o.end_photo_path is not distinct from p_photo_path and o.end_skip_reason is not distinct from p_skip_reason then", "if found then"),
 ("resume_unchecked_evidence", "resume does not check photo-or-reason",
  "  if not public.walkthrough_visit__evidence_ok(p_photo_path, p_skip_reason) then\n    return jsonb_build_object('ok', false, 'code', 'photo_or_reason', 'error', 'Add a photo, or write at least 10 characters about why there is none (not both).');\n  end if;\n  if p_photo_path is not null and not public.overseer__photo_ok(p_photo_path, w.id) then\n    return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'The photo is missing or not valid.');\n  end if;\n\n  select * into o from public.walkthrough_visit_interruption where visit_id = v.id and ended_at is null for update;",
  "  select * into o from public.walkthrough_visit_interruption where visit_id = v.id and ended_at is null for update;"),
 ("allowance_not_shown", "the allowance left is always the full 60 minutes",
  "'pause_allowance_left_microseconds', public.walkthrough_visit__pause_cap_us() - least(v_pause, public.walkthrough_visit__pause_cap_us()),", "'pause_allowance_left_microseconds', public.walkthrough_visit__pause_cap_us(),"),
]
out = []
for mid, desc, old, new in M:
    if only and mid != only: continue
    pairs = old if isinstance(old, list) else [(old, new)]
    t2 = text
    for o, nw in pairs:
        n = t2.count(o)
        if n != 1:
            print(f"BAD-MUTATION {mid}: pattern occurs {n} times"); sys.exit(9)
        t2 = t2.replace(o, nw)
    open(f"{work}/{mid}.sql", "w", encoding="utf-8").write(t2)
    out.append(mid + "\t" + desc)
open(f"{work}/list.tsv", "w", encoding="utf-8").write("\n".join(out) + "\n")
print(len(out), "mutations prepared")
PY
[ $? = 0 ] || exit 9
survived=0; caught=0; broken=0; equivalent=0
while IFS=$'\t' read -r mid desc; do
  [ -z "$mid" ] && continue
  out="$(ONLY_PROOF=1 MIGRATION_FILE="$WORK/$mid.sql" bash "$REPO/scripts/verify-walkthrough-interruption-sql.sh" 2>&1)"
  rc=$?
  if echo "$out" | grep -q 'MIGRATION FAILED\|MIGRATION ERRORS\|NO RESULT LINE\|BASE BUILD FAILED'; then
    echo "BROKEN    $mid  ($desc)  -> the mutated migration did not load / the proof did not report"; broken=$((broken+1)); continue
  fi
  failed="$(echo "$out" | grep -c '^FAIL ' || true)"
  if [ "$failed" -gt 0 ]; then
    echo "CAUGHT    $mid  ($desc)  -> $failed failing check(s); first: $(echo "$out" | grep '^FAIL ' | head -1 | cut -c1-110)"; caught=$((caught+1))
  elif [[ "$desc" == EQUIVALENT* ]]; then
    echo "EQUIVALENT $mid  ($desc)  -> survives on purpose: a second layer holds; the mutation that removes BOTH layers (alert_dedupe_off) is caught"; equivalent=$((equivalent+1))
  else
    echo "SURVIVED  $mid  ($desc)  <-- the proof did NOT notice"; survived=$((survived+1))
  fi
done < "$WORK/list.tsv"
echo
echo "mutations: caught $caught, equivalent-by-design $equivalent, survived $survived, broken $broken"
[ "$survived" = 0 ] && [ "$broken" = 0 ]
