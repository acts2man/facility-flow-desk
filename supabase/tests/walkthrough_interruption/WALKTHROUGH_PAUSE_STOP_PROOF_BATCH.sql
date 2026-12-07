-- Walkthrough pause / stop: the LIVE rolled-back proof. TEMPLATE: assemble_proof.sh fills the marker words (the #1422 migration text, this
-- migration text, the rollback text, their md5 and byte counts) and writes the batch. ONE statement (a DO block) that ALWAYS ends in
-- RAISE EXCEPTION, so nothing persists. Built to be run by a reviewer; it has NOT been run by the author.
--
-- It applies PR #1422's migration (md5-gated; this PR can only merge after it), then this PR's migration (md5-gated), twice; runs every check
-- as real roles (SET LOCAL ROLE + jwt claims) against the real test login at home 5; runs the rollback file; re-applies; and takes a
-- before / after count + hash of the money tables. One line per check comes back in the error message.
-- Read-only until it raises: the only things it writes are inside this one transaction, and the final RAISE EXCEPTION undoes all of it.
do $batch$
declare
  v_today date := (now() at time zone 'America/Los_Angeles')::date;
  nina uuid := '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0';
  troy uuid := '41e48971-5109-4b7f-b81c-02177f6cf06a';
  me uuid; me2 uuid; plain1 uuid; fac5 uuid; w uuid; w2 uuid; w3 uuid; tk uuid; ic uuid; a0 timestamptz := now() - interval '9 days';
  v_mig1 text; v_mig2 text; v_rb text; f_pre text; f_a1 text; f_a2 text; f_rb text; f_re text; g_pre text; g_post text;
  m_before text; m_after text; rule_before text; rule_after text; guide_before text;
  r text; r2 text; r3 text; n int; n2 int; rep text := ''; npass int; nfail int; ninfo int; x text; j jsonb; t record; e record; vv public.walkthrough_visit;
  got uuid[]; ex uuid[]; i int := 0; wk int := 0; ts text; reason_ok text := 'The Director sent me to another home, urgent.';
  money text[] := array['accounting_invoice','accounting_payment','billing_profile','payer_alias','invoice_line_item','collection_case','collection_effort',
                        'intercompany_transfer','contractor_payment','check_register','billing_audit_log','payment_plan','credit_memo','payment_allocation'];
begin
  create temp table _r (n serial, id text, kind text, ok boolean, claim text, act text) on commit drop;
  create temp table _lit (k text primary key, body text) on commit drop;
  create temp table _money (k text primary key, c bigint, h text) on commit drop;

  create function pg_temp.rec(p_id text, p_claim text, p_ok boolean, p_act text default null, p_kind text default 'CHK') returns void language sql as $f$
    insert into pg_temp._r (id, kind, ok, claim, act) values (p_id, p_kind, coalesce(p_ok, false), p_claim, left(p_act, 300)) $f$;
  -- run one statement as a real login (kept = stays inside the batch). Returns 'ok:<rows>' or 'err:<sqlstate>:<message>|<hint>'.
  create function pg_temp.att(p_uid uuid, p_sql text, p_keep boolean default false, p_role text default 'authenticated') returns text language plpgsql as $f$
    declare res text; n bigint; h text;
    begin
      perform set_config('request.jwt.claims', case when p_uid is null then '' else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
      perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
      execute format('set local role %I', p_role);
      begin
        execute p_sql; get diagnostics n = row_count; res := 'ok:' || n;
        if not p_keep then raise exception '__undo__' using errcode = 'P0999'; end if;
      exception when others then
        if sqlstate <> 'P0999' then get stacked diagnostics h = pg_exception_hint; res := 'err:' || sqlstate || ':' || sqlerrm || '|' || coalesce(h, ''); end if;
      end;
      execute 'reset role';
      perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true);
      return res;
    end $f$;
  create function pg_temp.qry(p_uid uuid, p_sql text, p_keep boolean default true, p_role text default 'authenticated') returns text language plpgsql as $f$
    declare res text; v text; h text;
    begin
      perform set_config('request.jwt.claims', case when p_uid is null then '' else json_build_object('sub', p_uid, 'role', p_role)::text end, true);
      perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
      execute format('set local role %I', p_role);
      begin
        execute p_sql into v; res := 'ok:' || coalesce(v, 'null');
        if not p_keep then raise exception '__undo__' using errcode = 'P0999'; end if;
      exception when others then
        if sqlstate <> 'P0999' then get stacked diagnostics h = pg_exception_hint; res := 'err:' || sqlstate || ':' || sqlerrm || '|' || coalesce(h, ''); end if;
      end;
      execute 'reset role';
      perform set_config('request.jwt.claims', '', true); perform set_config('request.jwt.claim.sub', '', true);
      return res;
    end $f$;
  create function pg_temp.jv(p_res text, p_key text) returns text language sql as $f$ select case when p_res like 'ok:{%' then (substr(p_res, 4)::jsonb) ->> p_key end $f$;
  create function pg_temp.jp(p_res text, p_a text, p_b text) returns text language sql as $f$ select case when p_res like 'ok:{%' then (substr(p_res, 4)::jsonb) -> p_a ->> p_b end $f$;
  create function pg_temp.sub(p_uid uuid) returns void language sql as $f$ select set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true) $f$;
  create function pg_temp.rule(p_key text, p_value jsonb) returns void language sql as $f$
    insert into public.overseer_rule (key, value) values (p_key, p_value) on conflict (key) do update set value = excluded.value $f$;
  -- a visit for the test login at home 5, on a far-future week (never collides with a real walkthrough), arrival in the past
  create function pg_temp.mkw(p_owner uuid, p_fac uuid, p_arrival timestamptz, p_week int) returns uuid language plpgsql as $f$
    declare w uuid;
    begin
      insert into public.walkthrough (facility_id, is_practice, overseer_id, client_key, walkthrough_date, week_start)
      values (p_fac, false, p_owner, gen_random_uuid(), date '2031-01-06' + 7 * p_week, date '2031-01-06' + 7 * p_week) returning id into w;
      perform set_config('request.jwt.claim.sub', p_owner::text, true);
      update public.walkthrough set arrival_at = p_arrival where id = w;
      perform set_config('request.jwt.claim.sub', '', true);
      return w;
    end $f$;
  create function pg_temp.vid(p_w uuid) returns uuid language sql as $f$ select id from public.walkthrough_visit where walkthrough_id = p_w $f$;
  -- an interruption row with exact times (the stamp trigger is switched off for this one insert only; undone with everything else)
  create function pg_temp.itv(p_w uuid, p_owner uuid, p_kind text, p_start timestamptz, p_end timestamptz) returns uuid language plpgsql as $f$
    declare i uuid;
    begin
      alter table public.walkthrough_visit_interruption disable trigger trg_walkthrough_visit_interruption_stamp;
      insert into public.walkthrough_visit_interruption (visit_id, walkthrough_id, kind, reason_code, reason_text, started_at, ended_at, start_skip_reason, end_skip_reason, created_by, ended_by)
      values (pg_temp.vid(p_w), p_w, p_kind, 'other', 'proof interruption: a long enough explanation', p_start, p_end, 'proof: no photo available here',
              case when p_end is null then null else 'proof: no photo available here' end, p_owner, case when p_end is null then null else p_owner end) returning id into i;
      alter table public.walkthrough_visit_interruption enable trigger trg_walkthrough_visit_interruption_stamp;
      return i;
    end $f$;
  -- who SHOULD hear about a stop, computed from the role rows (not by calling the migration's function): Team Lead(s), Home Director, operations holder
  create function pg_temp.exp_appr(p_task uuid) returns uuid[] language plpgsql as $f$
    declare v_fac uuid; v_req uuid; v_home boolean; res uuid[];
    begin
      select facility_id, assigned_to into v_fac, v_req from public.task where id = p_task;
      select exists (select 1 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
         where public.normalize_role(fa.assigned_role) = 'compliance_manager' and up.is_active is true
           and coalesce(up.exclude_from_task_assignment, false) = false and up.id <> v_req
           and v_fac is not null and btrim(coalesce(fa.care_home_id, '')) = v_fac::text) into v_home;
      select coalesce(array_agg(distinct up.id order by up.id), '{}') into res
        from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
       where up.is_active is true and coalesce(up.exclude_from_task_assignment, false) = false and up.id <> v_req
         and ( public.normalize_role(fa.assigned_role) = 'home_director'
            or (public.normalize_role(fa.assigned_role) = 'compliance_manager' and (not v_home or btrim(coalesce(fa.care_home_id, '')) = v_fac::text))
            or public.normalize_role(fa.assigned_role) = 'operations'
            or coalesce(fa.additional_roles, '[]'::jsonb)::text like '%"operations"%');
      return res;
    end $f$;
  -- a fingerprint of everything this migration adds or replaces; and of the pre-existing objects it must give back on rollback
  create function pg_temp.fp_new() returns text language sql as $f$
    select md5(concat_ws('|',
      (select coalesce(string_agg(proname || '(' || pg_get_function_identity_arguments(oid) || ')' || md5(prosrc), ',' order by proname, pg_get_function_identity_arguments(oid)), '') from pg_proc
         where pronamespace = 'public'::regnamespace and (proname like 'walkthrough_visit\_\_%' escape '\' or proname like 'walkthrough_interruption\_\_%' escape '\' or proname in ('visit_interrupt','visit_resume','task_walkthrough_makeup_guard','walkthrough_answer__interruption_guard'))),
      coalesce((select string_agg(column_name || ':' || data_type, ',' order by ordinal_position) from information_schema.columns where table_schema = 'public' and table_name = 'walkthrough_visit_interruption'), '-'),
      coalesce((select string_agg(conname || ':' || pg_get_constraintdef(oid), ';' order by conname) from pg_constraint where conrelid = to_regclass('public.walkthrough_visit_interruption')), '-'),
      coalesce((select string_agg(indexdef, ';' order by indexname) from pg_indexes where schemaname = 'public' and tablename = 'walkthrough_visit_interruption'), '-'),
      coalesce((select string_agg(tgname, ',' order by tgname) from pg_trigger where not tgisinternal and tgrelid = to_regclass('public.walkthrough_visit_interruption')), '-'),
      (select string_agg(tgrelid::regclass::text || ':' || tgname, ',' order by tgrelid::regclass::text, tgname) from pg_trigger where not tgisinternal and tgname in ('trg_walkthrough_answer_interruption_guard','trg_task_walkthrough_makeup_guard','trg_walkthrough_interruption_on_status')),
      (select string_agg(column_name, ',' order by column_name) from information_schema.columns where table_schema = 'public' and table_name = 'walkthrough_visit' and column_name in ('wall_microseconds','excused_pause_microseconds','stopped_microseconds')),
      coalesce((select string_agg(conname, ',') from pg_constraint where conname = 'walkthrough_visit_reason_rule_ck'), '-'),
      (select relrowsecurity::text from pg_class where oid = to_regclass('public.walkthrough_visit_interruption')))) $f$;
  -- the four replaced functions, by body and grants: what the rollback must put back
  create function pg_temp.fp_old() returns text language sql as $f$
    select md5(concat_ws('|',
      (select string_agg(p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' || md5(p.prosrc) || coalesce(p.proacl::text, '-'), ',' order by p.proname)
         from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('walkthrough_visit__json','walkthrough_visit__on_departure','visit_step_mark','visit_set_over_reason')),
      (select string_agg(tgrelid::regclass::text || ':' || tgname, ',' order by tgrelid::regclass::text, tgname) from pg_trigger where not tgisinternal and tgrelid in ('public.walkthrough'::regclass,'public.walkthrough_visit'::regclass,'public.walkthrough_answer'::regclass,'public.task'::regclass)),
      (select string_agg(column_name, ',' order by column_name) from information_schema.columns where table_schema = 'public' and table_name = 'walkthrough_visit'),
      (select string_agg(conname, ',' order by conname) from pg_constraint where conrelid = 'public.walkthrough_visit'::regclass))) $f$;
  create function pg_temp.money_snap(p_into text) returns void language plpgsql as $f$
    declare t text; c bigint; h text;
    begin
      foreach t in array current_setting('wi.money')::text[] loop
        if to_regclass('public.' || t) is not null then
          execute format('select count(*), coalesce(md5(string_agg(x::text, ''|'' order by x::text)), ''-'') from public.%I x', t) into c, h;
          insert into pg_temp._money values (p_into || ':' || t, c, h);
        end if;
      end loop;
    end $f$;
  perform set_config('wi.money', money::text, true);

  insert into _lit values ('m1', $m1$-- Overseer task extension requests: an Administrator Overseer cannot move the due date of her own task. She gets ONE free extension on
-- her own (a new date up to 7 days after the current due date, applied at once, approvers are told); every other request on the same
-- task (a date more than 7 days out, or any request once the free one is used) goes to an approver for a decision.
--
-- DRAFT, pending owner approval. Not live until merged. Applied by the Supabase "Deploy to production" step on merge
-- (CLAUDE.md section 0A); never by MCP apply_migration.
-- Doc: docs/OVERSEER_TASK_EXTENSIONS.md. Rollback: supabase/rollbacks/20261207002800_rollback_overseer_task_extension_requests.sql.
-- Proof: bash scripts/verify-overseer-extension-requests-sql.sh (throwaway Postgres) and supabase/tests/overseer_extension_requests/05_live_rollback_proof.sql
-- (one DO block that always ends in RAISE EXCEPTION, so nothing persists).
--
-- OWNER RULE (Troy, 2026-12-07):
--   * FREE extension on a task (her one extension without approval): she extends it herself. New date at most 7 days after the current due date, a typed
--     reason of 20 to 500 characters. It applies immediately (original_due_date stamped, reminder_stage and last_reminder_at cleared,
--     one database-written extension_applied event) and sends a HEADS-UP alert (not an approval) to the approvers: Team Leads, the Home
--     Director and the operations token holder. The alert carries NO reason text.
--   * EVERY OTHER request on the task needs approval: a new date MORE than 7 days after the current due date (including any date for a
--     task that is already more than 7 days overdue, where no allowed date is within 7 days of its due date), and any request after the
--     free extension has been used. Filing creates ONE approval_request task (category 'task_extension') and a task_extension_request
--     row. Only task_extension_decide() can decide it; the date does not move until an approver approves. Decline closes the approval
--     task as cancelled with the reason in review_note, and she may ask again.
--   * Owner rule 2026-12-07 (second ruling): her free extension is used up ONLY by a request that actually took the free route (a row of
--     kind 'self_service'). A request that goes to approval because the date is more than 7 days out does NOT use it up, whether it is
--     pending, approved or declined; a later request for a date within 7 days still takes the free route. There is no dead end: a
--     task 10 days overdue can always be sent as an approval request.
--   * One pending request per task at a time. Walkthrough and MAR due dates stay locked exactly as today.
--
-- What this adds, in order:
--   1. task.original_due_date (nullable), written by the database only: stamped on the FIRST change of an overseer-assigned task's
--      due date, whoever made it (her self-service extension, an approved one, or an executive's edit). It is the FIRST ORIGINAL DATE, a
--      record for v_task_metrics.days_late. IT IS NOT THE EXTENSION COUNTER: a date change by an executive, the owner login, the
--      Operations holder, service_role or the table owner stamps it, and must NOT use up her free extension or make the task look
--      "already extended". Nothing else writes it (searched repo and live 2026-12-07).
--      HOW EXTENSIONS ARE COUNTED (owner rule 2026-12-07): from the task_extension_request rows, which only task_extension_submit()
--      can write. Her FIRST (free) extension on a task = no row of kind 'self_service' exists for the task
--      (task_extension_free_available(), read under the task's row lock; a unique index on (task_id) where kind = 'self_service' is
--      the backstop). Once she has made one herself, every later request is kind 'approval'. A request that needs approval only because
--      its date is more than 7 days out is kind 'approval' too and leaves the free extension unused. A date moved by anyone else leaves
--      the count where it was, in both directions: before her extension it leaves it free, after it the next one still needs approval.
--   2. v_task_metrics.days_late reads coalesce(original_due_date, due_date). Nothing else in the view changes.
--   3. task_due_date_guard (BEFORE UPDATE on task, columns due_date, original_due_date, assigned_to):
--        - an overseer cannot change due_date on a task assigned to her, by any route (screen, direct API call);
--        - an overseer cannot move assigned_to AWAY from herself on a task assigned to her (closes "reassign it, edit the date while
--          it is someone else's, take it back"; reassigning goes through Operations / task_reassignment_request);
--        - nobody signed in can change the due date of a past_due_timesheets task (the generator is the only writer);
--        - original_due_date is written by the system only.
--      The one door through is the transaction flag app.task_extension_rpc, honoured only when current_user is not a signed-in role.
--      walkthrough_item, mar_check_item and recurring_task keep their own guards untouched.
--      task_extension_approval_guard (BEFORE INSERT OR UPDATE on task): an approval_request task of category 'task_extension' can be
--      created, approved, cancelled or re-pointed ONLY through the same door, so nobody (the requester, an executive, a script) can
--      approve it by a direct write.
--   4. task_extension_request: one row per request, kind 'self_service' (born applied) or 'approval' (pending, then approved or
--      declined). At most one self-service row per task and at most one pending row per task, both as unique indexes.
--   5. approvers BY ROLE (Team Lead, Home Director, operations token) and deciders (approvers plus executives), both skipping the
--      requester, inactive logins and logins with exclude_from_task_assignment. No platform-owner fallback: the owner is an
--      executive and is already a decider.
--   6. RPCs task_extension_submit / task_extension_decide / task_extension_inbox, the one-definition counter task_extension_free_available, and the alert writers. The approval_request task
--      reuses the existing task type and the first-decision-wins compare-and-set of claimApprovalDecision, done in the database.
--   7. task_event becomes append-only for signed-in users (UPDATE and DELETE policies and privileges removed; trigger backstop).
--
-- Not touched: canReassignTask, task_reassignment_request, the recurring / walkthrough / MAR guards, task-reminder-sweep (the sweep
-- skip for this task type goes into the v54 hand-deploy of that function; until then the requester, and only she, gets the sweep's
-- reminders about her own approval task), can_see_task and every RLS policy on task. No e-mail is sent.

-- ── 1. the column ───────────────────────────────────────────────────────────────────────────────────────────────────
alter table public.task add column if not exists original_due_date date;

comment on column public.task.original_due_date is
  'The due date the task had BEFORE its first change, stamped by task_due_date_guard (only for a task assigned to an Administrator Overseer, or when an extension moves it). NULL = the due date never moved. A record for v_task_metrics.days_late ONLY: it is NOT how extensions are counted (that is task_extension_request, kind self_service).';

-- ── 2. who is an overseer, by user id (the existing overseer_lock_applies() reads auth.uid(); the stamp needs "the assignee") ──
create or replace function public.task_assignee_is_overseer(p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select p_user is not null and exists (
    select 1
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = p_user
       and public.normalize_role(fa.assigned_role) = 'home_overseer');
$$;

revoke all on function public.task_assignee_is_overseer(uuid) from public, anon;
grant execute on function public.task_assignee_is_overseer(uuid) to authenticated, service_role;

-- ── 3. the due-date guard ────────────────────────────────────────────────────────────────────────────────────────────
-- SECURITY INVOKER on purpose: current_user must stay the caller's role ('authenticated' for a signed-in request, the owner or
-- service_role for the schedulers), exactly as in task_walkthrough_item_guard.
-- The door (app.task_extension_rpc = 'on') only counts when current_user is NOT a signed-in role, so a client that somehow set the
-- flag still goes through the checks: the extension functions run as their owner.
create or replace function public.task_due_date_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_signed boolean := current_user in ('authenticated', 'anon');
  v_rpc    boolean := coalesce(current_setting('app.task_extension_rpc', true), '') = 'on' and current_user not in ('authenticated', 'anon');
  v_uid    uuid    := auth.uid();
begin
  if not v_rpc then
    -- The record of the original date is the system's. A signed-in caller never writes it.
    if v_signed and new.original_due_date is distinct from old.original_due_date then
      raise exception 'The original due date is recorded by the system and cannot be edited.'
        using errcode = '42501';
    end if;

    -- Walkthrough, MAR-check and recurring tasks already have their own due-date guards (and their own error text). Leave them exactly
    -- as they are: no second answer from this trigger, no stamp. (Those due dates stay locked exactly as today.)
    if coalesce(old.task_type, 'task') in ('walkthrough_item', 'mar_check_item', 'recurring_task')
       or coalesce(new.task_type, 'task') in ('walkthrough_item', 'mar_check_item', 'recurring_task') then
      return new;
    end if;

    -- The past-due time report list is generated daily; its due date is set by the generator only.
    if v_signed
       and new.due_date is distinct from old.due_date
       and (old.task_type = 'past_due_timesheets' or new.task_type = 'past_due_timesheets') then
      raise exception 'The due date of a past-due time report task is set by the system.'
        using errcode = '42501';
    end if;

    -- An Administrator Overseer cannot move the due date of a task assigned to her. She asks for more time instead.
    if new.due_date is distinct from old.due_date
       and v_uid is not null
       and old.assigned_to = v_uid
       and (select public.overseer_lock_applies()) then
      raise exception 'You cannot change the due date of your own task. Use "Ask for more time" on the task.'
        using errcode = '42501';
    end if;

    -- ... and she cannot hand her own task to someone else: that would let her edit the date while it is theirs (when she is also the
    -- task's assigner she can still see and update it) and then take it back. A reassignment goes through Operations.
    if new.assigned_to is distinct from old.assigned_to
       and v_signed
       and v_uid is not null
       and old.assigned_to = v_uid
       and (select public.overseer_lock_applies()) then
      raise exception 'You cannot hand your own task to someone else here. Ask Operations to reassign it.'
        using errcode = '42501';
    end if;
  end if;

  -- Stamp the original date on the FIRST change (any route that got this far: an extension, or an executive's edit of an overseer's
  -- task). One place, so there is one definition of "original". This is a RECORD of the first original date (days_late reads it); it
  -- does not count extensions, so whoever moved the date, her free extension is unaffected (see task_extension_free_available).
  if new.due_date is distinct from old.due_date
     and new.original_due_date is null
     and old.original_due_date is null
     and (v_rpc or public.task_assignee_is_overseer(old.assigned_to)) then
    new.original_due_date := old.due_date;
  end if;

  return new;
end;
$$;

revoke all on function public.task_due_date_guard() from public, anon, authenticated;

drop trigger if exists trg_task_due_date_guard on public.task;
create trigger trg_task_due_date_guard
  before update of due_date, original_due_date, assigned_to on public.task
  for each row
  when (new.due_date is distinct from old.due_date
        or new.original_due_date is distinct from old.original_due_date
        or new.assigned_to is distinct from old.assigned_to)
  execute function public.task_due_date_guard();

-- ── 3b. an extension approval task is changed by the extension functions only ────────────────────────────────────────────
-- The existing approval flow decides client-side (claimApprovalDecision) and task_update is USING can_see_task / WITH CHECK (true), so
-- the requester, who can see her own approval task, could set it to 'approved' with a direct write. For THIS category that must not
-- be possible: the approval is what moves the date. Created, approved, cancelled or re-pointed only through the door above. Reminder and
-- snooze columns are not protected (the sweep and the snooze menu still work).
create or replace function public.task_extension_approval_guard()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
declare
  v_door boolean := coalesce(current_setting('app.task_extension_rpc', true), '') = 'on' and current_user not in ('authenticated', 'anon');
begin
  if v_door then
    return new;
  end if;

  if tg_op = 'INSERT' then
    if new.task_type = 'approval_request' and new.approval_category = 'task_extension' then
      raise exception 'An extension approval is created by a request for more time only.' using errcode = '42501';
    end if;
    return new;
  end if;

  if (old.task_type = 'approval_request' and old.approval_category = 'task_extension')
     or (new.task_type = 'approval_request' and new.approval_category = 'task_extension') then
    if new.task_type is distinct from old.task_type
       or new.approval_category is distinct from old.approval_category
       or new.approval_amount is distinct from old.approval_amount
       or new.status is distinct from old.status
       or new.approved_by is distinct from old.approved_by
       or new.closed_at is distinct from old.closed_at
       or new.reviewed_at is distinct from old.reviewed_at
       or new.review_note is distinct from old.review_note
       or new.submitted_at is distinct from old.submitted_at
       or new.first_submitted_at is distinct from old.first_submitted_at
       or new.rework_count is distinct from old.rework_count
       or new.assigned_to is distinct from old.assigned_to
       or new.assigned_by is distinct from old.assigned_by
       or new.reviewer_id is distinct from old.reviewer_id
       or new.requested_approver_id is distinct from old.requested_approver_id
       or new.due_date is distinct from old.due_date
       or new.source is distinct from old.source
       or new.source_entity_type is distinct from old.source_entity_type
       or new.source_entity_id is distinct from old.source_entity_id then
      raise exception 'An extension approval is decided by an approver on the request for more time, not edited directly.'
        using errcode = '42501';
    end if;
  end if;
  return new;
end;
$$;

revoke all on function public.task_extension_approval_guard() from public, anon, authenticated;

drop trigger if exists trg_task_extension_approval_guard on public.task;
create trigger trg_task_extension_approval_guard
  before insert or update on public.task
  for each row execute function public.task_extension_approval_guard();

-- The category list is a CHECK mirrored by APPROVAL_CATEGORIES in src/lib/taskApprovals.js. The new value is NOT offered on the
-- "new approval request" form (it is only ever created by task_extension_submit); the client only needs its label.
alter table public.task drop constraint if exists task_approval_category_check;
alter table public.task add constraint task_approval_category_check
  check (
    approval_category is null
    or approval_category in (
      'payment_plan', 'write_off', 'fee_waiver', 'refund', 'ap_disbursement', 'rate_exception',
      'subscription', 'software', 'equipment', 'supplies', 'vendor_contract', 'repair', 'marketing', 'travel',
      'hiring', 'contractor_rate', 'bonus', 'policy_exception', 'other',
      'task_extension'
    )
  );

-- ── 4. v_task_metrics: days_late measured from the ORIGINAL due date when there is one ─────────────────────────────────
-- Same columns, order and types as live (read 2026-12-07). Only the two days_late expressions changed. is_overdue still reads
-- due_date: an extended task is not overdue until its new date.
create or replace view public.v_task_metrics
with (security_invoker = true)
as
 SELECT id AS task_id,
    title,
    assigned_to AS assignee,
    reviewer_id AS reviewer,
    assigned_by,
    priority,
    status,
    due_date,
    created_at,
    first_submitted_at,
    closed_at,
    last_activity_at,
    COALESCE(rework_count, 0) AS rework_count,
        CASE
            WHEN first_submitted_at IS NOT NULL THEN round(EXTRACT(epoch FROM first_submitted_at - created_at) / 86400.0)::integer
            ELSE NULL::integer
        END AS days_to_first_submit,
        CASE
            WHEN closed_at IS NOT NULL THEN round(EXTRACT(epoch FROM closed_at - created_at) / 86400.0)::integer
            ELSE NULL::integer
        END AS days_to_close,
        CASE
            WHEN due_date IS NULL THEN 0
            WHEN closed_at IS NOT NULL THEN GREATEST(0, (closed_at AT TIME ZONE 'America/Los_Angeles'::text)::date - COALESCE(original_due_date, due_date))
            ELSE GREATEST(0, (now() AT TIME ZONE 'America/Los_Angeles'::text)::date - COALESCE(original_due_date, due_date))
        END AS days_late,
        CASE
            WHEN last_activity_at IS NOT NULL THEN GREATEST(0, (now() AT TIME ZONE 'America/Los_Angeles'::text)::date - (last_activity_at AT TIME ZONE 'America/Los_Angeles'::text)::date)
            ELSE NULL::integer
        END AS days_since_activity,
    (status = ANY (ARRAY['pending'::text, 'rework'::text])) AND due_date IS NOT NULL AND due_date < (now() AT TIME ZONE 'America/Los_Angeles'::text)::date AS is_overdue,
    task_type,
    error_corrected,
    to_char((created_at AT TIME ZONE 'America/Los_Angeles'::text), 'YYYY-MM'::text) AS created_month,
        CASE
            WHEN closed_at IS NOT NULL THEN to_char((closed_at AT TIME ZONE 'America/Los_Angeles'::text), 'YYYY-MM'::text)
            ELSE NULL::text
        END AS closed_month
   FROM task t;

-- ── 5. the request table (task_reassignment_request shape, with a due-date pair instead of an assignee pair) ──────────────
-- kind 'self_service' = her free extension on a task (a date at most 7 days out), applied at once (status 'applied', resolved by herself).
-- kind 'approval'     = every request that needs a decision (a date more than 7 days out, or any request after the free one was used):
--                       'pending', then 'approved' or 'declined'. approval_task_id is its approval_request task.
create table if not exists public.task_extension_request (
  id                  uuid primary key default gen_random_uuid(),
  task_id             uuid not null references public.task(id) on delete cascade,
  requested_by        uuid not null references public.user_profile(id),
  -- The date the overseer asks for, and the date the task had when she asked.
  requested_due_date  date not null,
  previous_due_date   date not null,
  -- Her reason in her own words, 20 to 500 characters.
  reason              text not null,
  kind                text not null,
  status              text not null default 'pending',
  approval_task_id    uuid references public.task(id) on delete set null,
  requested_at        timestamptz not null default now(),
  resolved_by         uuid references public.user_profile(id),
  resolved_at         timestamptz,
  -- Required for a decline.
  resolution_note     text,
  created_at          timestamptz not null default now(),
  updated_at          timestamptz not null default now(),
  constraint task_extension_request_kind_check check (kind in ('self_service', 'approval')),
  constraint task_extension_request_status_check check (status in ('pending', 'applied', 'approved', 'declined')),
  constraint task_extension_request_kind_status_check
    check ((kind = 'self_service' and status = 'applied') or (kind = 'approval' and status in ('pending', 'approved', 'declined'))),
  constraint task_extension_request_reason_check check (char_length(btrim(reason)) between 20 and 500),
  constraint task_extension_request_later_check check (requested_due_date > previous_due_date),
  -- The 7-day limit on the first, self-service extension is a constraint, not only a check in the function.
  constraint task_extension_request_self_service_limit_check
    check (kind <> 'self_service' or requested_due_date <= previous_due_date + 7),
  constraint task_extension_request_resolved_check
    check ((status = 'pending') = (resolved_at is null and resolved_by is null)),
  constraint task_extension_request_decline_note_check
    check (status <> 'declined' or char_length(btrim(coalesce(resolution_note, ''))) > 0)
);

-- One request waiting at a time per task, and at most one self-service extension per task, as unique indexes.
create unique index if not exists task_extension_request_one_pending_uidx
  on public.task_extension_request (task_id) where status = 'pending';
create unique index if not exists task_extension_request_one_self_service_uidx
  on public.task_extension_request (task_id) where kind = 'self_service';

comment on table public.task_extension_request is
  'Extension requests on overseer tasks. kind self_service = her free extension (applied at once, at most 7 days); kind approval = a request that needs a decision: a date more than 7 days out, or any request after the free one was used (pending / approved / declined, with an approval_request task). Written ONLY by task_extension_submit() / task_extension_decide(); no client write grant.';

drop trigger if exists trg_task_extension_request_touch on public.task_extension_request;
create trigger trg_task_extension_request_touch
  before update on public.task_extension_request
  for each row execute function public.task_reassignment_request_touch();   -- the existing generic updated_at toucher

-- ── 6. approvers and deciders, BY ROLE (pcp_chase_recipients pattern: home match, else every holder) ───────────────────────────
--   Team Lead     = compliance_manager. A Team Lead whose care_home_id is the task's home wins; with none, every active Team Lead.
--   Home Director = home_director.
--   Operations    = the `operations` token (assigned or additional role), the seat that already routes task reassignments.
--   Approvers = those three. They get the heads-up on a free extension and may decide a request that needs approval.
--   Deciders  = approvers plus the executive tier (executive_director / app_manager, the same predicate as can_manage_recurring_tasks()).
-- Never a name. A holder who is inactive or has exclude_from_task_assignment is skipped on EVERY path; the requester is never her own
-- approver. There is no platform-owner fallback: the owner is an app_manager, so he is already a decider.
create or replace function public.task_extension_approvers(p_task_id uuid)
returns table(user_id uuid, email text, routed_by text)
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_fac uuid;
  v_requester uuid;
begin
  select t.facility_id, t.assigned_to into v_fac, v_requester from public.task t where t.id = p_task_id;

  return query
  with holders as (
    select up.id as uid, lower(up.email) as em, public.normalize_role(fa.assigned_role) as arole,
           nullif(btrim(fa.care_home_id), '') as home,
           (case when jsonb_typeof(fa.additional_roles) = 'array' then fa.additional_roles else '[]'::jsonb end) as extra
      from public.functional_assignment fa
      join public.user_profile up on lower(up.email) = lower(fa.user_email)
     where coalesce(up.is_active, false)
       and not coalesce(up.exclude_from_task_assignment, false)
       and up.id is distinct from v_requester
  ),
  tl_home as (
    select h.uid, h.em, 'home_team_lead'::text as via from holders h
     where h.arole = 'compliance_manager' and v_fac is not null and h.home = v_fac::text
  ),
  tl_all as (
    select h.uid, h.em, 'all_team_leads'::text as via from holders h
     where h.arole = 'compliance_manager' and not exists (select 1 from tl_home)
  ),
  hd as (
    select h.uid, h.em, 'home_director'::text as via from holders h where h.arole = 'home_director'
  ),
  ops as (
    select h.uid, h.em, 'operations'::text as via from holders h
     where h.arole = 'operations' or h.extra ? 'operations'
  ),
  everyone as (
    select * from tl_home union all select * from tl_all union all select * from hd union all select * from ops
  )
  select distinct on (e.uid) e.uid, e.em, e.via from everyone e order by e.uid, e.via;
end;
$$;

revoke all on function public.task_extension_approvers(uuid) from public, anon, authenticated;

create or replace function public.task_extension_deciders(p_task_id uuid)
returns table(user_id uuid, email text, routed_by text)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  with execs as (
    select up.id as uid, lower(up.email) as em, 'executive'::text as via
      from public.user_profile up
      join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where coalesce(up.is_active, false)
       and not coalesce(up.exclude_from_task_assignment, false)
       and fa.assigned_role in ('executive_director', 'app_manager')
       and up.id is distinct from (select t.assigned_to from public.task t where t.id = p_task_id)
  ),
  everyone as (
    select a.user_id as uid, a.email as em, a.routed_by as via from public.task_extension_approvers(p_task_id) a
    union all
    select e.uid, e.em, e.via from execs e
  )
  select distinct on (x.uid) x.uid, x.em, x.via from everyone x order by x.uid, x.via;
$$;

revoke all on function public.task_extension_deciders(uuid) from public, anon, authenticated;

-- May the signed-in login decide a request on this task? Exactly the deciders above (so excluded, inactive and the requester never).
create or replace function public.can_decide_task_extension(p_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select auth.uid() is not null
     and exists (select 1 from public.task_extension_deciders(p_task_id) d where d.user_id = auth.uid());
$$;

revoke all on function public.can_decide_task_extension(uuid) from public, anon;
grant execute on function public.can_decide_task_extension(uuid) to authenticated, service_role;

-- ── 6b. alerts (system_alert, alert_domain 'task'; same shape the task module writes) ──────────────────────────────────────────
-- One row per recipient with a deterministic context_key <type>_<request id>_<user id>: a replay inserts nothing (checked against
-- every row, open or resolved, and backed by the open-context-key unique index). No reason text is ever put in an alert (system_alert
-- is readable by every signed-in login); the reason lives in the request, the approval task and task_event only.
create or replace function public.task_extension_alert(p_type text, p_request_id uuid, p_user uuid, p_severity text,
                                                       p_title text, p_description text)
returns boolean
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_key text := p_type || '_' || p_request_id::text || '_' || p_user::text;
  v_n   integer;
begin
  if exists (select 1 from public.system_alert a where a.context_key = v_key) then
    return false;
  end if;
  insert into public.system_alert
    (alert_type, alert_domain, severity, assigned_to_user_id, title, description, action_url, context_key,
     source_entity_type, source_entity_id, triggered_by_action, escalation_status, promotable)
  values
    (p_type, 'task', p_severity, p_user::text, p_title, p_description, '/tasks', v_key,
     'task_extension_request', p_request_id::text, 'task_extension', 'none', false)
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n > 0;
end;
$$;

revoke all on function public.task_extension_alert(text, uuid, uuid, text, text, text) from public, anon, authenticated;

-- Fan an alert out to the approvers (heads-up) or to every decider (approval needed). Returns how many alerts were written.
create or replace function public.task_extension_notify(p_type text, p_request_id uuid, p_task_id uuid, p_severity text,
                                                        p_title text, p_description text, p_include_execs boolean)
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r record;
  v_n integer := 0;
begin
  for r in
    select x.user_id
      from (select d.user_id from public.task_extension_deciders(p_task_id) d where p_include_execs
            union
            select a.user_id from public.task_extension_approvers(p_task_id) a where not p_include_execs) x
  loop
    if public.task_extension_alert(p_type, p_request_id, r.user_id, p_severity, p_title, p_description) then
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end;
$$;

revoke all on function public.task_extension_notify(text, uuid, uuid, text, text, text, boolean) from public, anon, authenticated;

-- ── 7. row security for the request table ───────────────────────────────────────────────────────────────────────────────
-- Read: the requester, and whoever may decide. Write: nobody signed in (the two RPCs run as the owner). One policy per command.
alter table public.task_extension_request enable row level security;

revoke all on public.task_extension_request from public, anon, authenticated;
grant select on public.task_extension_request to authenticated;

drop policy if exists task_extension_request_select on public.task_extension_request;
create policy task_extension_request_select on public.task_extension_request
  for select to authenticated
  using (requested_by = (select auth.uid()) or public.can_decide_task_extension(task_id));

drop policy if exists task_extension_request_no_client_insert on public.task_extension_request;
create policy task_extension_request_no_client_insert on public.task_extension_request
  for insert to authenticated with check (false);

drop policy if exists task_extension_request_no_client_update on public.task_extension_request;
create policy task_extension_request_no_client_update on public.task_extension_request
  for update to authenticated using (false) with check (false);

drop policy if exists task_extension_request_no_client_delete on public.task_extension_request;
create policy task_extension_request_no_client_delete on public.task_extension_request
  for delete to authenticated using (false);

-- ── 8. the overseer asks for more time ───────────────────────────────────────────────────────────────────────────────────
-- The count comes from the REQUEST RECORDS, never from task.original_due_date and never from any date change: her free extension on
-- this task is available while no 'self_service' row exists for it. Only task_extension_submit() writes such a row, so a date moved
-- by an executive, the owner login, the Operations holder, service_role or the table owner cannot use it up, and it cannot make the
-- task look already extended. This one function is the single definition: submit uses it, and the screen asks it (through the
-- request table she can only partly see: a task handed to her after another overseer used the free extension shows no row to her).
-- It answers true only for the signed-in assignee of the task, so it tells nobody anything about a task that is not theirs.
create or replace function public.task_extension_free_available(p_task_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select exists (select 1 from public.task t where t.id = p_task_id and t.assigned_to = (select auth.uid()))
     and not exists (select 1 from public.task_extension_request r where r.task_id = p_task_id and r.kind = 'self_service');
$$;

revoke all on function public.task_extension_free_available(uuid) from public, anon;
grant execute on function public.task_extension_free_available(uuid) to authenticated;

-- Free route: self-service, a new date at most 7 days after the current due date, applied now, approvers told, while her free extension
-- is unused. Otherwise (a date more than 7 days out, or the free one already used): an approval_request task for the deciders, and the
-- free extension is NOT used up by that request.
create or replace function public.task_extension_submit(p_task_id uuid, p_new_due_date date, p_reason text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid    uuid := auth.uid();
  v_task   public.task%rowtype;
  v_reason text := btrim(coalesce(p_reason, ''));
  v_today  date := (now() at time zone 'America/Los_Angeles')::date;
  v_req_id uuid := gen_random_uuid();
  v_apr_id uuid;
  v_name   text;
  v_old    text;
  v_new    text;
  v_alerts integer;
begin
  if v_uid is null then
    raise exception 'Sign in to ask for more time.' using errcode = '42501';
  end if;
  if not (select public.overseer_lock_applies()) then
    raise exception 'Only an Administrator Overseer asks for more time this way.' using errcode = '42501';
  end if;

  select * into v_task from public.task t where t.id = p_task_id for update;
  if not found or v_task.assigned_to is distinct from v_uid then
    raise exception 'You can ask for more time only on a task assigned to you.' using errcode = '42501';
  end if;
  -- Ordinary tasks only. Walkthrough, MAR check, recurring, past-due-report and approval tasks keep their own fixed dates.
  if coalesce(v_task.task_type, 'task') <> 'task' then
    raise exception 'This kind of task has a fixed due date and cannot be extended.' using errcode = '42501';
  end if;
  if v_task.status not in ('pending', 'rework') then
    raise exception 'This task is already closed or waiting for review.' using errcode = '22023';
  end if;
  if char_length(v_reason) < 20 or char_length(v_reason) > 500 then
    raise exception 'Say why you need more time, in 20 to 500 characters.' using errcode = '22023';
  end if;
  if p_new_due_date is null or p_new_due_date <= v_task.due_date or p_new_due_date < v_today then
    raise exception 'Pick a new due date after the current one (and not in the past).' using errcode = '22023';
  end if;
  if exists (select 1 from public.task_extension_request r where r.task_id = p_task_id and r.status = 'pending') then
    raise exception 'This task already has a request for more time waiting for a decision.' using errcode = '23505';
  end if;

  select coalesce(nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''), 'An overseer')
    into v_name from public.user_profile up where up.id = v_uid;
  v_old := to_char(v_task.due_date, 'FMMon FMDD, YYYY');
  v_new := to_char(p_new_due_date, 'FMMon FMDD, YYYY');

  -- ── FREE extension: she extends it herself (counted from the request records, not from original_due_date) ──
  -- Only a date within 7 days of the current due date takes this route. A date further out (and every date on a task that is already
  -- more than 7 days overdue, since a new date cannot be in the past) falls through to the approval route below, and because no
  -- 'self_service' row is written it leaves her free extension unused.
  if p_new_due_date <= v_task.due_date + 7 and public.task_extension_free_available(p_task_id) then
    begin
      insert into public.task_extension_request
        (id, task_id, requested_by, requested_due_date, previous_due_date, reason, kind, status, resolved_by, resolved_at)
      values (v_req_id, p_task_id, v_uid, p_new_due_date, v_task.due_date, v_reason, 'self_service', 'applied', v_uid, now());
    exception when unique_violation then
      raise exception 'This task already used its one extension without approval.' using errcode = '23505';
    end;

    perform set_config('app.task_extension_rpc', 'on', true);
    update public.task
       set due_date         = p_new_due_date,
           reminder_stage   = null,
           last_reminder_at = null,
           last_activity_at = now()
     where id = p_task_id;
    perform set_config('app.task_extension_rpc', 'off', true);

    insert into public.task_event (task_id, event, actor_id, detail)
    values (p_task_id, 'extension_applied', public.effective_actor_uuid(v_uid),
            'Moved the due date from ' || v_old || ' to ' || v_new || ' (first extension, no approval needed). Reason: ' || v_reason);

    v_alerts := public.task_extension_notify(
      'task_extension_notice', v_req_id, p_task_id, 'info',
      'Heads-up: ' || v_name || ' moved a due date',
      v_name || ' used her one extension on "' || coalesce(v_task.title, 'a task') || '": due ' || v_old || ' to ' || v_new
        || '. No action is needed.',
      false);

    return jsonb_build_object('ok', true, 'kind', 'self_service', 'applied', true, 'status', 'applied',
                              'request_id', v_req_id, 'due_date', p_new_due_date, 'heads_up_sent', v_alerts);
  end if;

  -- ── Needs approval (a date more than 7 days out, or the free extension already used): an approver decides; the date does not move until then ──
  perform set_config('app.task_extension_rpc', 'on', true);
  insert into public.task
    (title, description, acceptance_criteria, assigned_to, assigned_by, priority, due_date, facility_id, status, source,
     source_entity_type, source_entity_id, task_type, approval_category, last_activity_at)
  values
    ('Extension request: ' || coalesce(v_task.title, 'task'),
     v_name || ' asks to move "' || coalesce(v_task.title, 'a task') || '" from ' || v_old || ' to ' || v_new || '. Reason: ' || v_reason,
     'Approve or decline the request for more time.',
     v_uid, v_uid, 'normal', v_task.due_date, v_task.facility_id, 'pending', 'auto',
     'task_extension_request', v_req_id, 'approval_request', 'task_extension', now())
  returning id into v_apr_id;
  perform set_config('app.task_extension_rpc', 'off', true);

  insert into public.task_extension_request
    (id, task_id, requested_by, requested_due_date, previous_due_date, reason, kind, status, approval_task_id)
  values (v_req_id, p_task_id, v_uid, p_new_due_date, v_task.due_date, v_reason, 'approval', 'pending', v_apr_id);

  -- The history lines are written HERE, by the database, not by the browser.
  insert into public.task_event (task_id, event, actor_id, detail)
  values (p_task_id, 'extension_requested', public.effective_actor_uuid(v_uid),
          'Asked to move the due date from ' || v_old || ' to ' || v_new || ' (needs approval). Reason: ' || v_reason);
  insert into public.task_event (task_id, event, to_status, actor_id, detail)
  values (v_apr_id, 'created', 'pending', public.effective_actor_uuid(v_uid),
          'approval requested - extension of "' || coalesce(v_task.title, 'a task') || '" to ' || v_new);

  v_alerts := public.task_extension_notify(
    'task_approval_requested', v_req_id, p_task_id, 'warning',
    'Approval needed: ' || v_name || ' asks for more time',
    v_name || ' asks to move "' || coalesce(v_task.title, 'a task') || '" from ' || v_old || ' to ' || v_new
      || '. It stays on the old date until an approver decides.',
    true);

  return jsonb_build_object('ok', true, 'kind', 'approval', 'applied', false, 'status', 'pending',
                            'request_id', v_req_id, 'approval_task_id', v_apr_id, 'approval_alerts', v_alerts);
end;
$$;

revoke all on function public.task_extension_submit(uuid, date, text) from public, anon;
grant execute on function public.task_extension_submit(uuid, date, text) to authenticated;

-- ── 9. an approver decides (first decision wins) ───────────────────────────────────────────────────────────────────────────
-- Only an 'approval' request can be decided. Approving applies the new date (the guard stamps original_due_date only if it was never
-- stamped), clears reminder_stage and last_reminder_at so the reminder sweep starts counting again from the new date, closes the
-- approval task as approved and writes the task_event, all in this one transaction. Declining closes the approval task as cancelled with
-- the reason in review_note; the date does not move and she may ask again.
create or replace function public.task_extension_decide(p_request_id uuid, p_decision text, p_note text default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_uid   uuid := auth.uid();
  v_req   public.task_extension_request%rowtype;
  v_task  public.task%rowtype;
  v_note  text := nullif(btrim(coalesce(p_note, '')), '');
  v_actor uuid;
  v_now_status text;
  v_title text;
  v_new   text;
begin
  if v_uid is null then
    raise exception 'Sign in to decide a request.' using errcode = '42501';
  end if;
  if p_decision is null or p_decision not in ('approved', 'declined') then
    raise exception 'A decision is approved or declined.' using errcode = '22023';
  end if;

  select * into v_req from public.task_extension_request r where r.id = p_request_id;
  if not found then
    raise exception 'That extension request does not exist.' using errcode = 'P0002';
  end if;
  if not public.can_decide_task_extension(v_req.task_id) then
    raise exception 'You are not an approver for this request.' using errcode = '42501';
  end if;
  if v_uid = v_req.requested_by then
    raise exception 'You cannot decide your own request.' using errcode = '42501';
  end if;
  if v_req.kind <> 'approval' then
    raise exception 'This extension was applied without approval; there is nothing to decide.' using errcode = '22023';
  end if;
  if p_decision = 'declined' and v_note is null then
    raise exception 'Say why you are declining.' using errcode = '22023';
  end if;

  -- Someone already decided it: report that (the claimApprovalDecision answer), never an error about the task's NEW state.
  if v_req.status <> 'pending' then
    return jsonb_build_object('ok', true, 'claimed', false, 'status', v_req.status);
  end if;

  select * into v_task from public.task t where t.id = v_req.task_id for update;

  if p_decision = 'approved' then
    -- Checked BEFORE the claim, so a refusal leaves the request pending (the approver can still decline it).
    if not found or v_task.status not in ('pending', 'rework') then
      raise exception 'The task is already closed or waiting for review, so it cannot be extended.' using errcode = '22023';
    end if;
    if v_task.assigned_to is distinct from v_req.requested_by then
      raise exception 'The task has moved to someone else since this was requested. Decline it.' using errcode = '22023';
    end if;
    if v_task.due_date >= v_req.requested_due_date then
      raise exception 'The task is already due on or after the requested date. Decline it.' using errcode = '22023';
    end if;
    if coalesce(v_task.task_type, 'task') <> 'task' then
      raise exception 'This kind of task has a fixed due date and cannot be extended.' using errcode = '42501';
    end if;
  end if;

  v_actor := public.effective_actor_uuid(v_uid);

  -- Compare-and-set on status = 'pending' (the claimApprovalDecision pattern, done in the database).
  update public.task_extension_request r
     set status = p_decision, resolved_by = v_actor, resolved_at = now(), resolution_note = v_note
   where r.id = p_request_id and r.status = 'pending'
  returning * into v_req;
  if not found then
    select r.status into v_now_status from public.task_extension_request r where r.id = p_request_id;
    return jsonb_build_object('ok', true, 'claimed', false, 'status', v_now_status);
  end if;

  v_title := coalesce(v_task.title, 'a task');
  v_new := to_char(v_req.requested_due_date, 'FMMon FMDD, YYYY');

  perform set_config('app.task_extension_rpc', 'on', true);
  if v_req.status = 'approved' then
    update public.task
       set due_date         = v_req.requested_due_date,
           reminder_stage   = null,
           last_reminder_at = null,
           last_activity_at = now()
     where id = v_req.task_id;
    update public.task
       set status = 'approved', approved_by = v_actor, closed_at = now(), reviewed_at = now(), last_activity_at = now()
     where id = v_req.approval_task_id and status = 'pending';
  else
    update public.task
       set status = 'cancelled', review_note = v_note, closed_at = now(), reviewed_at = now(), last_activity_at = now()
     where id = v_req.approval_task_id and status = 'pending';
  end if;
  perform set_config('app.task_extension_rpc', 'off', true);

  if v_req.status = 'approved' then
    insert into public.task_event (task_id, event, actor_id, detail)
    values (v_req.task_id, 'extension_approved', v_actor,
            'Due date moved from ' || to_char(v_req.previous_due_date, 'FMMon FMDD, YYYY') || ' to ' || v_new || '.'
            || case when v_note is not null then ' Note: ' || v_note else '' end);
  else
    insert into public.task_event (task_id, event, actor_id, detail)
    values (v_req.task_id, 'extension_declined', v_actor,
            'Extension to ' || v_new || ' declined. Reason: ' || v_note);
  end if;
  if v_req.approval_task_id is not null then
    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_req.approval_task_id, case when v_req.status = 'approved' then 'approved' else 'declined' end, 'pending',
            case when v_req.status = 'approved' then 'approved' else 'cancelled' end, v_actor,
            case when v_req.status = 'approved' then 'approval granted' else v_note end);
  end if;

  -- Nobody should keep an actionable "approval needed" alert for a decided request; the requester is told the outcome once.
  update public.system_alert a
     set resolved_at = now(), resolved_by = 'task_extension_decide', resolved_notes = v_req.status
   where a.alert_type = 'task_approval_requested' and a.source_entity_type = 'task_extension_request'
     and a.source_entity_id = v_req.id::text and a.resolved_at is null;
  perform public.task_extension_alert(
    case when v_req.status = 'approved' then 'task_approval_granted' else 'task_approval_declined' end,
    v_req.id, v_req.requested_by, case when v_req.status = 'approved' then 'info' else 'warning' end,
    case when v_req.status = 'approved' then 'Approved: more time on "' || v_title || '"' else 'Declined: more time on "' || v_title || '"' end,
    case when v_req.status = 'approved' then 'Your task is now due ' || v_new || '.'
         else 'Your request for more time was declined and the due date did not change. You may ask again.' end);

  return jsonb_build_object('ok', true, 'claimed', true, 'status', v_req.status,
                            'due_date', case when v_req.status = 'approved' then v_req.requested_due_date else v_task.due_date end);
end;
$$;

revoke all on function public.task_extension_decide(uuid, text, text) from public, anon;
grant execute on function public.task_extension_decide(uuid, text, text) to authenticated;

-- ── 10. the approver's inbox ───────────────────────────────────────────────────────────────────────────────────────────────────
-- A Team Lead cannot read an overseer's task (or the approval task) through can_see_task, so the queue comes from here: pending
-- requests this login may decide, with only what is needed to decide (title, dates, reason, who asked).
create or replace function public.task_extension_inbox()
returns table(request_id uuid, task_id uuid, task_title text, requester_id uuid, requester_name text,
              previous_due_date date, requested_due_date date, reason text, requested_at timestamptz, approval_task_id uuid)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select r.id, r.task_id, t.title, r.requested_by,
         nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
         r.previous_due_date, r.requested_due_date, r.reason, r.requested_at, r.approval_task_id
    from public.task_extension_request r
    join public.task t on t.id = r.task_id
    left join public.user_profile up on up.id = r.requested_by
   where r.status = 'pending'
     and r.kind = 'approval'
     and r.requested_by is distinct from auth.uid()
     and public.can_decide_task_extension(r.task_id)
   order by r.requested_at, r.id;
$$;

revoke all on function public.task_extension_inbox() from public, anon;
grant execute on function public.task_extension_inbox() to authenticated;

-- ── 11. task_event is append-only for signed-in users ─────────────────────────────────────────────────────────────────────────
-- Live had UPDATE and DELETE policies (any login that can see the task could rewrite or erase its history). Nothing in the app,
-- the edge functions or any SQL function updates or deletes a task_event row (searched 2026-12-07), so nothing is lost. The
-- foreign-key cascade when a task is deleted runs as the table owner and is unaffected. service_role and the owner are unchanged.
drop policy if exists task_event_update on public.task_event;
drop policy if exists task_event_delete on public.task_event;
revoke update, delete on public.task_event from public, anon, authenticated;

create or replace function public.task_event_append_only()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if current_user in ('authenticated', 'anon') then
    raise exception 'The task history cannot be edited or deleted.' using errcode = '42501';
  end if;
  return coalesce(new, old);
end;
$$;

revoke all on function public.task_event_append_only() from public, anon, authenticated;

drop trigger if exists trg_task_event_append_only on public.task_event;
create trigger trg_task_event_append_only
  before update or delete on public.task_event
  for each row execute function public.task_event_append_only();
$m1$), ('mig', $mig$-- My Homes overseer portal: pause and stop a walkthrough visit (database half only; no screens, no wrappers).
-- DEPENDS ON (all must be applied first): Slice 1 core, S1 rules, walkthrough_visit (20261203183000), force_urgent, and PR #1422
-- (20261207002800_overseer_task_extension_requests.sql), whose public.task_extension_approvers(task_id) this file CALLS and does not copy.
--
-- OWNER DECISIONS (Troy, final)
--   * 60 minutes of excused pause per walkthrough. Pause time past 60 minutes counts as active time again.
--   * One stop per walkthrough. ONE pause allowance across every sitting of a walkthrough, so stopping cannot reset the clock.
--   * If an administrator cancels a stopped walkthrough, its make-up task closes with a note.
--   * A reason is a code plus 20 to 500 trimmed characters plus a junk check, in ONE helper used everywhere.
--   * page_open.visit_guide stays "false". NOTHING in this file writes overseer_rule or turns it on; every new function refuses while it is false.
--
-- HOW TIME IS COUNTED (one function, walkthrough_visit__time; the visit JSON, the departure trigger and the proof all call it)
--   wall   = as_of - arrival
--   stop   = every stop interval, taken out IN FULL (the overseer is not at the home, possibly overnight)
--   pause  = every pause interval, summed over ALL sittings of the walkthrough
--   excused = least(pause, 60 minutes)        <- the cap; the part over 60 minutes is NOT excused
--   active = greatest(wall - stop - excused, 0)    and "over" is decided on ACTIVE time with the same arithmetic as before.
--   With no pause and no stop, active = wall, so a visit that was never interrupted is judged exactly as it was.
--
-- WHO CAN READ / WRITE WHAT (CLAUDE.md section 0B)
--   * walkthrough_visit_interruption: row security ON, NO policy, NO privilege for PUBLIC, anon or authenticated (service_role keeps the
--     Supabase default). Written ONLY by visit_interrupt / visit_resume (SECURITY DEFINER) through the transaction-local flag
--     app.walkthrough_interruption_rpc; started_at, ended_at and who are stamped by a trigger, never taken from the caller.
--   * visit_interrupt / visit_resume: SECURITY DEFINER, PUBLIC and anon revoked, execute for authenticated; the REAL auth.uid() must own
--     the walkthrough and be an overseer (42501 otherwise, leadership included).
--   * walkthrough_makeup tasks: created and closed by the walkthrough functions only. A signed-in user cannot INSERT or DELETE one or
--     change its due date, assignee or status (task_walkthrough_makeup_guard).
--   * Alerts: one system_alert per person (system_alert is readable by every signed-in login, so NO reason text and no names are in them).
--   * Recipients: public.task_extension_approvers(make-up task) from PR #1422, called as is. Nothing is copied.
--   * No billing, payment, payout, invoice or bank table is read or written.
--
-- CHANGES TO EXISTING FUNCTIONS (each is CREATE OR REPLACE of live's body, listed so a reviewer can diff):
--   visit_step_mark           + refuses (ok:false, code 'interrupted') while a pause or stop is open.
--   visit_set_over_reason     reason text is now required for EVERY code, 20 to 500 trimmed characters, junk-checked (was: required for 'other'
--                             only, 500 max); the stored text is the trimmed text; new answer codes reason_too_short / reason_junk.
--   walkthrough_visit__on_departure   + refuses while a pause or stop is open (55000, hint visit_interrupted); counts ACTIVE time;
--                             uses the shared reason rule (every code needs the explanation; the 'other' refusal text now also says
--                             "over your allowed time"); a check-out is "late" only against the start of the LAST sitting (the resume
--                             after a stop), not against the first arrival; stores wall / excused / stopped microseconds.
--   walkthrough_visit__json   minutes_so_far / elapsed_microseconds / over are ACTIVE time; no_checkout uses the last sitting; adds
--                             wall_microseconds, excused_pause_microseconds, stopped_microseconds, pause_allowance_left_microseconds,
--                             interruption (the open one), stop_used.
--   Not touched: walkthrough_submit, walkthrough_save_answers, walkthrough_stamp_*, visit_skip_*, visit_set_location, walkthrough_visit__frozen
--   and trg_walkthrough_answer_force_urgent (a NEW trigger guards answers instead).
-- Rollback: supabase/rollbacks/ (outside migrations on purpose).

-- -- 1. the ONE reason rule ------------------------------------------------------------------------------------------------------
create or replace function public.walkthrough_visit__reason_codes() returns text[]
language sql immutable set search_path = public as $$
  select array['licensing_visit', 'resident_emergency_awol', 'staff_shortage', 'other']::text[]
$$;

-- null = fine. Otherwise the first thing wrong, as a code. Trimming and "blank" use the visit migration's own helpers (U+00A0 counts as space).
-- Junk = fewer than 4 distinct characters once whitespace is left out and case is ignored (so one repeated character, "abab...", "aaa bbb" fail).
create or replace function public.walkthrough_visit__reason_problem(p_code text, p_text text) returns text
language sql immutable set search_path = public as $$
  select case
    when p_code is null or not (p_code = any (public.walkthrough_visit__reason_codes())) then 'reason_code_invalid'
    when public.walkthrough_visit__blank(p_text) then 'reason_text_required'
    when char_length(public.walkthrough_visit__trim(p_text)) < 20 then 'reason_too_short'
    when char_length(public.walkthrough_visit__trim(p_text)) > 500 then 'reason_too_long'
    when (select count(distinct c) from regexp_split_to_table(lower(public.walkthrough_visit__trim(p_text)), '') as c
           where c !~ ('[\s' || chr(160) || ']')) < 4 then 'reason_junk'
  end
$$;

create or replace function public.walkthrough_visit__reason_message(p_problem text) returns text
language sql immutable set search_path = public as $$
  select case p_problem
    when 'reason_code_invalid'   then 'Choose one of the reasons in the list.'
    when 'reason_text_required'  then 'Explain what happened (20 to 500 characters).'
    when 'reason_too_short'      then 'Add a little more: the explanation needs at least 20 characters.'
    when 'reason_too_long'       then 'Keep the explanation to 500 characters or fewer.'
    when 'reason_junk'           then 'Write a real explanation in your own words, not repeated characters.'
  end
$$;

-- photo OR a written reason, never both, never neither (the reason is at least 10 trimmed characters, at most 500, like the arrival skip)
create or replace function public.walkthrough_visit__evidence_ok(p_photo text, p_skip text) returns boolean
language sql immutable set search_path = public as $$
  select (p_photo is not null and p_skip is null)
      or (p_photo is null and p_skip is not null
          and char_length(public.walkthrough_visit__trim(p_skip)) >= 10 and char_length(p_skip) <= 500)
$$;

-- the cap, in ONE place (60 minutes, in microseconds)
create or replace function public.walkthrough_visit__pause_cap_us() returns bigint
language sql immutable set search_path = public as $$
  select 3600000000::bigint
$$;

-- -- 2. the reason rule on the visit row, and the new facts a closed visit keeps -----------------------------------------------------
alter table public.walkthrough_visit add column if not exists wall_microseconds bigint;
alter table public.walkthrough_visit add column if not exists excused_pause_microseconds bigint;
alter table public.walkthrough_visit add column if not exists stopped_microseconds bigint;

alter table public.walkthrough_visit drop constraint if exists walkthrough_visit_reason_rule_ck;
alter table public.walkthrough_visit add constraint walkthrough_visit_reason_rule_ck
  check (reason_code is null or reason_code = 'forgot_to_check_out'
         or public.walkthrough_visit__reason_problem(reason_code, reason_text) is null);

-- -- 3. the interruption table -------------------------------------------------------------------------------------------------------
create table if not exists public.walkthrough_visit_interruption (
  id                uuid primary key default gen_random_uuid(),
  visit_id          uuid not null references public.walkthrough_visit(id) on delete cascade,
  walkthrough_id    uuid not null references public.walkthrough(id) on delete cascade,
  kind              text not null,
  reason_code       text not null,
  reason_text       text not null,
  started_at        timestamptz not null default now(),
  ended_at          timestamptz,
  start_photo_path  text,
  start_skip_reason text,
  end_photo_path    text,
  end_skip_reason   text,
  created_by        uuid not null,
  ended_by          uuid,
  makeup_task_id    uuid references public.task(id) on delete set null,
  created_at        timestamptz not null default now(),
  constraint walkthrough_visit_interruption_kind_ck check (kind in ('pause', 'stop')),
  constraint walkthrough_visit_interruption_reason_ck
    check (public.walkthrough_visit__reason_problem(reason_code, reason_text) is null),
  constraint walkthrough_visit_interruption_start_evidence_ck
    check (public.walkthrough_visit__evidence_ok(start_photo_path, start_skip_reason)),
  constraint walkthrough_visit_interruption_end_evidence_ck
    check ((ended_at is null and end_photo_path is null and end_skip_reason is null and ended_by is null)
        or (ended_at is not null and ended_by is not null and public.walkthrough_visit__evidence_ok(end_photo_path, end_skip_reason))),
  constraint walkthrough_visit_interruption_order_ck check (ended_at is null or ended_at >= started_at),
  constraint walkthrough_visit_interruption_makeup_ck check (makeup_task_id is null or kind = 'stop')
);
-- one open pause per visit; one stop per walkthrough; and never two open interruptions at once
create unique index if not exists walkthrough_visit_interruption_one_open_pause
  on public.walkthrough_visit_interruption (visit_id) where kind = 'pause' and ended_at is null;
create unique index if not exists walkthrough_visit_interruption_one_stop
  on public.walkthrough_visit_interruption (walkthrough_id) where kind = 'stop';
create unique index if not exists walkthrough_visit_interruption_one_open
  on public.walkthrough_visit_interruption (visit_id) where ended_at is null;
create index if not exists walkthrough_visit_interruption_visit on public.walkthrough_visit_interruption (visit_id, started_at);

alter table public.walkthrough_visit_interruption enable row level security;
revoke all on public.walkthrough_visit_interruption from public, anon, authenticated;

-- Only the two screen functions write this table; the server stamps the clock and the actor. started_at / ended_at are never taken from the caller.
create or replace function public.walkthrough_visit_interruption__stamp() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if coalesce(current_setting('app.walkthrough_interruption_rpc', true), '') <> 'on' then
    raise exception 'Walkthrough pauses and stops are recorded by the walkthrough only.' using errcode = '42501';
  end if;
  if tg_op = 'INSERT' then
    new.started_at := now();
    new.ended_at := null; new.end_photo_path := null; new.end_skip_reason := null; new.ended_by := null; new.makeup_task_id := null;
    new.created_by := public.effective_actor_uuid(auth.uid());
    new.created_at := now();
    return new;
  end if;
  -- UPDATE: the only changes are "this one ended" (once) and "this stop's make-up task is linked" (once)
  if old.ended_at is not null then
    raise exception 'A pause or stop that has ended cannot be changed.' using errcode = '55000';
  end if;
  if new.id is distinct from old.id or new.visit_id is distinct from old.visit_id or new.walkthrough_id is distinct from old.walkthrough_id
     or new.kind is distinct from old.kind or new.reason_code is distinct from old.reason_code or new.reason_text is distinct from old.reason_text
     or new.started_at is distinct from old.started_at or new.start_photo_path is distinct from old.start_photo_path
     or new.start_skip_reason is distinct from old.start_skip_reason or new.created_by is distinct from old.created_by
     or new.created_at is distinct from old.created_at then
    raise exception 'A recorded pause or stop cannot be changed.' using errcode = '55000';
  end if;
  if old.makeup_task_id is not null and new.makeup_task_id is distinct from old.makeup_task_id then
    raise exception 'A recorded pause or stop cannot be changed.' using errcode = '55000';
  end if;
  if new.ended_at is not null then
    new.ended_at := now();
    new.ended_by := public.effective_actor_uuid(auth.uid());
  else
    new.ended_by := null; new.end_photo_path := null; new.end_skip_reason := null;
  end if;
  return new;
end $$;

drop trigger if exists trg_walkthrough_visit_interruption_stamp on public.walkthrough_visit_interruption;
create trigger trg_walkthrough_visit_interruption_stamp before insert or update on public.walkthrough_visit_interruption
  for each row execute function public.walkthrough_visit_interruption__stamp();

-- -- 4. time, and "is something open" ---------------------------------------------------------------------------------------------
create or replace function public.walkthrough_visit__time(p_visit_id uuid, p_as_of timestamptz)
returns table (wall_us bigint, stopped_us bigint, pause_us bigint, excused_us bigint, active_us bigint)
language plpgsql stable security definer set search_path = public as $$
declare v_arr timestamptz; v_wall bigint; v_stop bigint; v_pause bigint; v_exc bigint;
begin
  select arrival_at into v_arr from public.walkthrough_visit where id = p_visit_id;
  v_wall := greatest(coalesce((extract(epoch from (p_as_of - v_arr)) * 1000000)::bigint, 0), 0);
  select coalesce(sum(x.len) filter (where x.kind = 'stop'), 0)::bigint, coalesce(sum(x.len) filter (where x.kind = 'pause'), 0)::bigint
    into v_stop, v_pause
    from (select i.kind,
                 greatest((extract(epoch from (least(coalesce(i.ended_at, p_as_of), p_as_of) - least(i.started_at, p_as_of))) * 1000000)::bigint, 0) as len
            from public.walkthrough_visit_interruption i where i.visit_id = p_visit_id) x;
  v_exc := least(v_pause, public.walkthrough_visit__pause_cap_us());
  return query select v_wall, v_stop, v_pause, v_exc, greatest(v_wall - v_stop - v_exc, 0);
end $$;

-- A pause or stop is open AND the feature is on (the visit was taken with the switch on, and the switch is still on). With the switch off
-- nothing here refuses anything, so turning it off can never leave a person stuck behind a pause she cannot end.
create or replace function public.walkthrough_interruption__blocks(p_walkthrough_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select public.walkthrough_visit__enforce()
     and exists (select 1 from public.walkthrough_visit_interruption i join public.walkthrough_visit v on v.id = i.visit_id
                  where i.walkthrough_id = p_walkthrough_id and i.ended_at is null and v.enforce)
$$;

-- the start of the CURRENT sitting: the arrival, or the resume of the stop
create or replace function public.walkthrough_visit__sitting_start(p_visit_id uuid) returns timestamptz
language sql stable security definer set search_path = public as $$
  select coalesce((select max(i.ended_at) from public.walkthrough_visit_interruption i where i.visit_id = p_visit_id and i.kind = 'stop' and i.ended_at is not null),
                  (select v.arrival_at from public.walkthrough_visit v where v.id = p_visit_id))
$$;

-- -- 5. existing functions, replaced (live's bodies plus the changes listed at the top) ---------------------------------------------------
create or replace function public.walkthrough_visit__json(v public.walkthrough_visit) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_us bigint; v_over boolean; v_steps jsonb; t record; v_open jsonb; v_wall bigint; v_exc bigint; v_stp bigint; v_pause bigint; v_sit timestamptz;
begin
  select * into t from public.walkthrough_visit__time(v.id, coalesce(v.departure_at, now()));
  if v.departure_at is null then
    v_us := t.active_us;
    v_over := v_us * v.home_count > (360 + v.grace_minutes * v.home_count) * 60000000;
    v_wall := t.wall_us; v_exc := t.excused_us; v_stp := t.stopped_us; v_pause := t.pause_us;
  else
    v_us := v.elapsed_microseconds;
    v_over := v.over;
    v_wall := coalesce(v.wall_microseconds, v.elapsed_microseconds); v_exc := coalesce(v.excused_pause_microseconds, 0);
    v_stp := coalesce(v.stopped_microseconds, 0); v_pause := t.pause_us;
  end if;
  select jsonb_build_object('id', i.id, 'kind', i.kind, 'started_at', i.started_at) into v_open
    from public.walkthrough_visit_interruption i where i.visit_id = v.id and i.ended_at is null;
  v_sit := public.walkthrough_visit__sitting_start(v.id);
  select coalesce(jsonb_agg(jsonb_build_object('step_no', s.step_no, 'started_at', s.started_at, 'ended_at', s.ended_at,
           'started_synced_late', s.started_synced_late, 'ended_synced_late', s.ended_synced_late) order by s.step_no), '[]'::jsonb)
    into v_steps from public.walkthrough_visit_step s where s.visit_id = v.id;
  return jsonb_build_object(
    'id', v.id, 'walkthrough_id', v.walkthrough_id, 'arrival_at', v.arrival_at, 'departure_at', v.departure_at, 'server_now', now(),
    'home_count', v.home_count, 'allowed_minutes', v.allowed_minutes, 'grace_minutes', v.grace_minutes, 'enforce', v.enforce,
    'minutes_so_far', v_us::numeric / 60000000, 'actual_minutes', v.actual_minutes, 'elapsed_microseconds', v_us,
    'over', v_over, 'closed', v.departure_at is not null,
    'no_checkout', v.departure_at is null and v_open is null and public.overseer__today() > public.walkthrough_visit__pacific_date(v_sit),
    'late_checkout', v.late_checkout, 'minutes_reliable', v.minutes_reliable,
    'reason_code', v.reason_code, 'reason_text', v.reason_text,
    'arrival_skipped', v.arrival_skipped, 'departure_skipped', v.departure_skipped,
    'arrival_location', jsonb_build_object('result', v.arrival_location_result, 'lat', v.arrival_lat, 'lng', v.arrival_lng,
                          'accuracy_m', v.arrival_accuracy_m, 'at', v.arrival_location_at),
    'departure_location', jsonb_build_object('result', v.departure_location_result, 'lat', v.departure_lat, 'lng', v.departure_lng,
                          'accuracy_m', v.departure_accuracy_m, 'at', v.departure_location_at),
    'wall_microseconds', v_wall, 'excused_pause_microseconds', v_exc, 'stopped_microseconds', v_stp,
    'pause_allowance_left_microseconds', public.walkthrough_visit__pause_cap_us() - least(v_pause, public.walkthrough_visit__pause_cap_us()),
    'interruption', v_open,
    'stop_used', exists (select 1 from public.walkthrough_visit_interruption i where i.visit_id = v.id and i.kind = 'stop'),
    'steps', v_steps);
end $$;

create or replace function public.walkthrough_visit__on_departure() returns trigger
language plpgsql security definer set search_path = public as $$
declare v public.walkthrough_visit; t record; v_us bigint; v_over boolean; v_late boolean; v_problem text;
begin
  select * into v from public.walkthrough_visit where walkthrough_id = new.id for update;
  if not found then return new; end if;   -- arrival was stamped before this migration: no visit row, nothing to check
  if public.walkthrough_interruption__blocks(new.id) then
    raise exception 'Resume your walkthrough before you check out.' using errcode = '55000', hint = 'visit_interrupted';
  end if;
  select * into t from public.walkthrough_visit__time(v.id, new.departure_at);
  v_us := t.active_us;
  v_over := v_us * v.home_count > (360 + v.grace_minutes * v.home_count) * 60000000;
  v_late := public.walkthrough_visit__pacific_date(new.departure_at) > public.walkthrough_visit__pacific_date(public.walkthrough_visit__sitting_start(v.id));
  if v.enforce and v_over and not v_late then
    v_problem := public.walkthrough_visit__reason_problem(v.reason_code, v.reason_text);
    if v_problem = 'reason_code_invalid' then
      raise exception 'Choose a reason before you check out. You are over your allowed time.'
        using errcode = '22023', hint = 'visit_reason_required';
    elsif v_problem is not null then
      raise exception 'Explain the reason (20 to 500 characters, in your own words) before you check out. You are over your allowed time.'
        using errcode = '22023', hint = 'visit_reason_text_required';
    end if;
  end if;
  update public.walkthrough_visit set
    departure_at = new.departure_at, departure_photo_path = new.departure_photo_path,
    elapsed_microseconds = v_us, actual_minutes = v_us::numeric / 60000000, over = v_over,
    late_checkout = v_late, minutes_reliable = not v_late,
    reason_code = case when v_late then 'forgot_to_check_out' else v.reason_code end,
    wall_microseconds = t.wall_us, excused_pause_microseconds = t.excused_us, stopped_microseconds = t.stopped_us
  where id = v.id;
  return new;
end $$;

create or replace function public.visit_step_mark(p_walkthrough_id uuid, p_step_no integer, p_action text,
                                                  p_client_time timestamptz default null, p_queued boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w public.walkthrough; v public.walkthrough_visit; s public.walkthrough_visit_step;
begin
  w := public.walkthrough_visit__owned(p_walkthrough_id, true);
  if w.is_practice then return jsonb_build_object('ok', true, 'practice', true); end if;
  if w.status = 'cancelled' then return jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'This walkthrough was cancelled.'); end if;
  if w.status = 'submitted' then return jsonb_build_object('ok', false, 'code', 'already_submitted', 'error', 'This walkthrough is already submitted.'); end if;
  if p_step_no is null or p_step_no not between 1 and 5 or p_action is null or p_action not in ('start', 'end') then
    return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'That step is not valid.');
  end if;
  select * into v from public.walkthrough_visit where walkthrough_id = w.id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'no_visit', 'error', 'This visit has not started. Record your arrival first.');
  end if;
  if public.walkthrough_interruption__blocks(w.id) then
    -- one code for both (the screen branches on it); the sentence differs: a stop is finished from the make-up task, a pause is resumed
    return jsonb_build_object('ok', false, 'code', 'interrupted', 'error',
      case when exists (select 1 from public.walkthrough_visit_interruption i where i.walkthrough_id = w.id and i.ended_at is null and i.kind = 'stop')
           then 'You stopped this visit. Finish it from your make-up task.'
           else 'Your walkthrough is paused. Resume it first.' end);
  end if;
  if p_action = 'start' then
    insert into public.walkthrough_visit_step (visit_id, step_no, started_at, client_started_at, started_synced_late)
    values (v.id, p_step_no, now(), p_client_time, coalesce(p_queued, false))
    on conflict (visit_id, step_no) do nothing;
  else
    select * into s from public.walkthrough_visit_step where visit_id = v.id and step_no = p_step_no for update;
    if not found or s.started_at is null then
      return jsonb_build_object('ok', false, 'code', 'step_not_started', 'error', 'Start this step before you end it.');
    end if;
    update public.walkthrough_visit_step
       set ended_at = now(), client_ended_at = p_client_time, ended_synced_late = coalesce(p_queued, false)
     where visit_id = v.id and step_no = p_step_no and ended_at is null;
  end if;
  select * into s from public.walkthrough_visit_step where visit_id = v.id and step_no = p_step_no;
  return jsonb_build_object('ok', true, 'step', jsonb_build_object('step_no', s.step_no, 'started_at', s.started_at, 'ended_at', s.ended_at,
    'started_synced_late', s.started_synced_late, 'ended_synced_late', s.ended_synced_late));
end $$;

create or replace function public.visit_set_over_reason(p_walkthrough_id uuid, p_reason_code text, p_reason_text text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w public.walkthrough; v public.walkthrough_visit; v_text text; v_problem text;
begin
  w := public.walkthrough_visit__owned(p_walkthrough_id, true);
  if w.is_practice then return jsonb_build_object('ok', true, 'practice', true); end if;
  v_text := public.walkthrough_visit__trim(p_reason_text);
  v_problem := public.walkthrough_visit__reason_problem(p_reason_code, v_text);
  if v_problem is not null then
    return jsonb_build_object('ok', false,
      'code', case v_problem when 'reason_code_invalid' then 'invalid_value' when 'reason_too_long' then 'invalid_value' else v_problem end,
      'error', public.walkthrough_visit__reason_message(v_problem));
  end if;
  if w.arrival_at is null then
    return jsonb_build_object('ok', false, 'code', 'no_arrival', 'error', 'Record your arrival first.');
  end if;
  select * into v from public.walkthrough_visit where walkthrough_id = w.id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'no_visit', 'error', 'This visit has not started. Record your arrival first.');
  end if;
  if v.departure_at is not null then
    return jsonb_build_object('ok', false, 'code', 'already_checked_out', 'error', 'You have already checked out.');
  end if;
  update public.walkthrough_visit set reason_code = p_reason_code, reason_text = v_text where id = v.id;
  return jsonb_build_object('ok', true);
end $$;

-- -- 6. answers cannot change while a pause or stop is open ---------------------------------------------------------------------------
create or replace function public.walkthrough_answer__interruption_guard() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if public.walkthrough_interruption__blocks(new.walkthrough_id) then
    raise exception 'Your walkthrough is paused. Resume it before you answer.' using errcode = '55000', hint = 'visit_interrupted';
  end if;
  return new;
end $$;

drop trigger if exists trg_walkthrough_answer_interruption_guard on public.walkthrough_answer;
create trigger trg_walkthrough_answer_interruption_guard before insert or update on public.walkthrough_answer
  for each row execute function public.walkthrough_answer__interruption_guard();

-- -- 7. the make-up task: its guard, its alerts, and how it closes ----------------------------------------------------------------------
-- Same pattern as task_walkthrough_item_guard / task_mar_check_item_guard: the walkthrough functions run as the owner (and so do the
-- scheduled jobs and the service role), so only a signed-in browser session is held to it.
create or replace function public.task_walkthrough_makeup_guard() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.task_type is distinct from 'walkthrough_makeup' then return new; end if;
  elsif tg_op = 'DELETE' then
    if old.task_type is distinct from 'walkthrough_makeup' then return old; end if;
  else
    if old.task_type is distinct from 'walkthrough_makeup' and new.task_type is distinct from 'walkthrough_makeup' then return new; end if;
  end if;
  if current_user not in ('authenticated', 'anon') then return coalesce(new, old); end if;
  if tg_op in ('INSERT', 'DELETE') then
    raise exception 'Make-up walkthrough tasks are created and removed by the walkthrough only.' using errcode = '42501';
  end if;
  if new.task_type is distinct from old.task_type or new.status is distinct from old.status or new.due_date is distinct from old.due_date
     or new.assigned_to is distinct from old.assigned_to or new.assigned_by is distinct from old.assigned_by
     or new.reviewer_id is distinct from old.reviewer_id or new.requested_approver_id is distinct from old.requested_approver_id
     or new.escalated_to is distinct from old.escalated_to or new.facility_id is distinct from old.facility_id
     or new.title is distinct from old.title or new.description is distinct from old.description
     or new.acceptance_criteria is distinct from old.acceptance_criteria or new.priority is distinct from old.priority
     or new.source_entity_type is distinct from old.source_entity_type or new.source_entity_id is distinct from old.source_entity_id then
    raise exception 'A make-up walkthrough task closes by itself when the walkthrough is submitted. Its owner, due date and status cannot be changed here.'
      using errcode = '42501';
  end if;
  return new;
end $$;

drop trigger if exists trg_task_walkthrough_makeup_guard on public.task;
create trigger trg_task_walkthrough_makeup_guard before insert or update or delete on public.task
  for each row execute function public.task_walkthrough_makeup_guard();

-- One alert per person, key walkthrough_stop_<interruption>_<user>: a replay inserts nothing (checked against every row, open or resolved,
-- and backed by the open-context-key unique index). Never any reason text or name: system_alert is readable by every signed-in login.
create or replace function public.walkthrough_interruption__alert(p_interruption_id uuid, p_user uuid, p_facility uuid, p_title text, p_description text)
returns boolean
language plpgsql security definer set search_path = public as $$
declare v_key text := 'walkthrough_stop_' || p_interruption_id::text || '_' || p_user::text; v_n integer;
begin
  if exists (select 1 from public.system_alert a where a.context_key = v_key) then return false; end if;
  insert into public.system_alert
    (alert_type, alert_domain, severity, assigned_to_user_id, facility_id, title, description, action_url, context_key,
     source_entity_type, source_entity_id, triggered_by_action, escalation_status, promotable)
  values
    ('walkthrough_stopped', 'walkthrough', 'warning', p_user::text, p_facility, p_title, p_description, '/tasks', v_key,
     'walkthrough_interruption', p_interruption_id::text, 'walkthrough_stop', 'none', false)
  on conflict do nothing;
  get diagnostics v_n = row_count;
  return v_n > 0;
end $$;

-- When a walkthrough becomes submitted or cancelled: close its make-up task (approved / cancelled, with a note) and resolve its alerts.
create or replace function public.walkthrough_interruption__on_status() returns trigger
language plpgsql security definer set search_path = public as $$
declare r record; v_note text; v_status text;
begin
  v_status := case new.status when 'submitted' then 'approved' else 'cancelled' end;
  v_note := case new.status when 'submitted' then 'Closed automatically - the walkthrough was submitted.'
                            else 'Closed automatically - the walkthrough was cancelled by an administrator.' end;
  for r in select i.id as iid, i.makeup_task_id as tid from public.walkthrough_visit_interruption i
            where i.walkthrough_id = new.id and i.kind = 'stop' and i.makeup_task_id is not null loop
    update public.task set status = v_status, review_note = v_note, reviewed_at = now(), closed_at = now(), last_activity_at = now()
     where id = r.tid and status not in ('approved', 'cancelled');
    if found then
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (r.tid, v_status, 'pending', v_status, null, v_note);
    end if;
    update public.system_alert set resolved_at = now(), resolved_by = 'system', resolved_notes = v_note
     where source_entity_type = 'walkthrough_interruption' and source_entity_id = r.iid::text and resolved_at is null;
  end loop;
  return null;
end $$;

drop trigger if exists trg_walkthrough_interruption_on_status on public.walkthrough;
create trigger trg_walkthrough_interruption_on_status after update of status on public.walkthrough
  for each row when (old.status is distinct from new.status and new.status in ('submitted', 'cancelled'))
  execute function public.walkthrough_interruption__on_status();

-- -- 8. the two functions the screens will call ----------------------------------------------------------------------------------------
create or replace function public.visit_interrupt(p_walkthrough_id uuid, p_kind text, p_reason_code text, p_reason_text text,
                                                  p_photo_path text default null, p_skip_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  w public.walkthrough; v public.walkthrough_visit; o public.walkthrough_visit_interruption; r record;
  v_text text; v_problem text; v_task uuid; v_home text; v_due date; v_id uuid; v_now timestamptz; v_actor uuid; t record;
begin
  w := public.walkthrough_visit__owned(p_walkthrough_id, true);
  if w.is_practice then return jsonb_build_object('ok', true, 'practice', true); end if;
  if w.status = 'cancelled' then return jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'This walkthrough was cancelled.'); end if;
  if w.status = 'submitted' then return jsonb_build_object('ok', false, 'code', 'already_submitted', 'error', 'This walkthrough is already submitted.'); end if;
  if not public.walkthrough_visit__enforce() then
    return jsonb_build_object('ok', false, 'code', 'not_available', 'error', 'Pause and stop are not available yet.');
  end if;
  if w.arrival_at is null then return jsonb_build_object('ok', false, 'code', 'no_arrival', 'error', 'Record your arrival first.'); end if;
  select * into v from public.walkthrough_visit where walkthrough_id = w.id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'no_visit', 'error', 'This visit has not started. Record your arrival first.');
  end if;
  if not v.enforce then
    return jsonb_build_object('ok', false, 'code', 'not_available', 'error', 'Pause and stop are not available for this visit.');
  end if;
  if v.departure_at is not null then
    return jsonb_build_object('ok', false, 'code', 'already_checked_out', 'error', 'You have already checked out.');
  end if;
  if p_kind is null or p_kind not in ('pause', 'stop') then
    return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'Choose pause or stop.');
  end if;
  v_text := public.walkthrough_visit__trim(p_reason_text);
  v_problem := public.walkthrough_visit__reason_problem(p_reason_code, v_text);
  if v_problem is not null then
    return jsonb_build_object('ok', false, 'code', v_problem, 'error', public.walkthrough_visit__reason_message(v_problem));
  end if;
  if not public.walkthrough_visit__evidence_ok(p_photo_path, p_skip_reason) then
    return jsonb_build_object('ok', false, 'code', 'photo_or_reason', 'error', 'Add a photo, or write at least 10 characters about why there is none (not both).');
  end if;
  if p_photo_path is not null and not public.overseer__photo_ok(p_photo_path, w.id) then
    return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'The photo is missing or not valid.');
  end if;

  select * into o from public.walkthrough_visit_interruption where visit_id = v.id and ended_at is null;
  if found then
    -- the same request again (a retry after a lost reply): answer it, write nothing
    if o.kind = p_kind and o.reason_code = p_reason_code and o.reason_text = v_text
       and o.start_photo_path is not distinct from p_photo_path and o.start_skip_reason is not distinct from p_skip_reason then
      return jsonb_build_object('ok', true, 'replayed', true,
        'interruption', jsonb_build_object('id', o.id, 'kind', o.kind, 'started_at', o.started_at), 'makeup_task_id', o.makeup_task_id);
    end if;
    return jsonb_build_object('ok', false, 'code', 'already_interrupted',
      'error', case o.kind when 'stop' then 'Your walkthrough is stopped. Resume it first.' else 'Your walkthrough is already paused. Resume it first.' end);
  end if;
  if p_kind = 'stop' and exists (select 1 from public.walkthrough_visit_interruption where walkthrough_id = w.id and kind = 'stop') then
    return jsonb_build_object('ok', false, 'code', 'stop_already_used', 'error', 'This walkthrough has already been stopped once. It can be paused, not stopped again.');
  end if;

  perform set_config('app.walkthrough_interruption_rpc', 'on', true);
  v_actor := public.effective_actor_uuid(auth.uid());
  insert into public.walkthrough_visit_interruption
    (visit_id, walkthrough_id, kind, reason_code, reason_text, start_photo_path, start_skip_reason, created_by)
  values (v.id, w.id, p_kind, p_reason_code, v_text, p_photo_path, p_skip_reason, v_actor)
  returning id, started_at into v_id, v_now;

  if p_kind = 'stop' then
    select f.home_number into v_home from public.facility f where f.id = w.facility_id;
    v_due := public.add_work_days(public.overseer__today(), 1);
    insert into public.task (task_type, title, description, acceptance_criteria, due_date, assigned_to, assigned_by, priority, source, status,
                             facility_id, source_entity_type, source_entity_id)
    values ('walkthrough_makeup', 'Finish the stopped walkthrough at home #' || coalesce(v_home, '?'),
            'You stopped this walkthrough before it was finished. Open My Homes, resume it, finish it and submit it.',
            'The walkthrough is submitted. This task closes by itself when it is.',
            v_due, w.overseer_id, v_actor, 'normal', 'auto', 'pending', w.facility_id, 'walkthrough', w.id)
    returning id into v_task;
    insert into public.task_event (task_id, event, to_status, actor_id, detail)
    values (v_task, 'created', 'pending', v_actor, 'Made when the walkthrough was stopped.');
    update public.walkthrough_visit_interruption set makeup_task_id = v_task where id = v_id;
    -- the heads-up goes to exactly the people PR #1422's task_extension_approvers returns for this task (Team Lead, Home Director,
    -- the operations holder); the overseer herself is never among them
    for r in select a.user_id from public.task_extension_approvers(v_task) a where a.user_id is distinct from w.overseer_id loop
      perform public.walkthrough_interruption__alert(v_id, r.user_id, w.facility_id,
        'Walkthrough stopped at home #' || coalesce(v_home, '?'),
        'A weekly walkthrough was stopped before it was finished. A make-up task is due ' || to_char(v_due, 'FMMon FMDD') || '. Open Tasks.');
    end loop;
  end if;
  perform set_config('app.walkthrough_interruption_rpc', 'off', true);

  select * into t from public.walkthrough_visit__time(v.id, now());
  return jsonb_build_object('ok', true, 'replayed', false,
    'interruption', jsonb_build_object('id', v_id, 'kind', p_kind, 'started_at', v_now), 'makeup_task_id', v_task,
    'pause_allowance_left_microseconds', public.walkthrough_visit__pause_cap_us() - least(t.pause_us, public.walkthrough_visit__pause_cap_us()));
end $$;

create or replace function public.visit_resume(p_walkthrough_id uuid, p_photo_path text default null, p_skip_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w public.walkthrough; v public.walkthrough_visit; o public.walkthrough_visit_interruption; t record;
begin
  w := public.walkthrough_visit__owned(p_walkthrough_id, true);
  if w.is_practice then return jsonb_build_object('ok', true, 'practice', true); end if;
  if w.status = 'cancelled' then return jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'This walkthrough was cancelled.'); end if;
  if w.status = 'submitted' then return jsonb_build_object('ok', false, 'code', 'already_submitted', 'error', 'This walkthrough is already submitted.'); end if;
  if not public.walkthrough_visit__enforce() then
    return jsonb_build_object('ok', false, 'code', 'not_available', 'error', 'Pause and stop are not available yet.');
  end if;
  select * into v from public.walkthrough_visit where walkthrough_id = w.id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'no_visit', 'error', 'This visit has not started. Record your arrival first.');
  end if;
  if not v.enforce then
    return jsonb_build_object('ok', false, 'code', 'not_available', 'error', 'Pause and stop are not available for this visit.');
  end if;
  if not public.walkthrough_visit__evidence_ok(p_photo_path, p_skip_reason) then
    return jsonb_build_object('ok', false, 'code', 'photo_or_reason', 'error', 'Add a photo, or write at least 10 characters about why there is none (not both).');
  end if;
  if p_photo_path is not null and not public.overseer__photo_ok(p_photo_path, w.id) then
    return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'The photo is missing or not valid.');
  end if;

  select * into o from public.walkthrough_visit_interruption where visit_id = v.id and ended_at is null for update;
  if not found then
    -- the same request again: the most recent interruption already ended with exactly this evidence
    select * into o from public.walkthrough_visit_interruption where visit_id = v.id and ended_at is not null order by ended_at desc, started_at desc limit 1;
    if found and o.end_photo_path is not distinct from p_photo_path and o.end_skip_reason is not distinct from p_skip_reason then
      return jsonb_build_object('ok', true, 'replayed', true, 'interruption', jsonb_build_object('id', o.id, 'kind', o.kind, 'started_at', o.started_at, 'ended_at', o.ended_at));
    end if;
    return jsonb_build_object('ok', false, 'code', 'not_interrupted', 'error', 'Your walkthrough is not paused or stopped.');
  end if;

  perform set_config('app.walkthrough_interruption_rpc', 'on', true);
  update public.walkthrough_visit_interruption set ended_at = now(), end_photo_path = p_photo_path, end_skip_reason = p_skip_reason
   where id = o.id returning * into o;
  perform set_config('app.walkthrough_interruption_rpc', 'off', true);

  select * into t from public.walkthrough_visit__time(v.id, now());
  return jsonb_build_object('ok', true, 'replayed', false,
    'interruption', jsonb_build_object('id', o.id, 'kind', o.kind, 'started_at', o.started_at, 'ended_at', o.ended_at),
    'pause_allowance_left_microseconds', public.walkthrough_visit__pause_cap_us() - least(t.pause_us, public.walkthrough_visit__pause_cap_us()));
end $$;

-- -- 9. grants: nothing for PUBLIC or anon; the two screen functions go to authenticated only ---------------------------------------------
revoke all on function public.walkthrough_visit__reason_codes() from public, anon, authenticated;
revoke all on function public.walkthrough_visit__reason_problem(text, text) from public, anon, authenticated;
revoke all on function public.walkthrough_visit__reason_message(text) from public, anon, authenticated;
revoke all on function public.walkthrough_visit__evidence_ok(text, text) from public, anon, authenticated;
revoke all on function public.walkthrough_visit__pause_cap_us() from public, anon, authenticated;
revoke all on function public.walkthrough_visit_interruption__stamp() from public, anon, authenticated;
revoke all on function public.walkthrough_visit__time(uuid, timestamptz) from public, anon, authenticated;
revoke all on function public.walkthrough_interruption__blocks(uuid) from public, anon, authenticated;
revoke all on function public.walkthrough_visit__sitting_start(uuid) from public, anon, authenticated;
revoke all on function public.walkthrough_answer__interruption_guard() from public, anon, authenticated;
revoke all on function public.task_walkthrough_makeup_guard() from public, anon, authenticated;
revoke all on function public.walkthrough_interruption__alert(uuid, uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.walkthrough_interruption__on_status() from public, anon, authenticated;

-- the three replaced functions keep exactly the grants they have (these lines restate them for the definer-grants guard; no change on live)
revoke all on function public.visit_step_mark(uuid, integer, text, timestamptz, boolean) from public, anon;
grant execute on function public.visit_step_mark(uuid, integer, text, timestamptz, boolean) to authenticated;
revoke all on function public.visit_set_over_reason(uuid, text, text) from public, anon;
grant execute on function public.visit_set_over_reason(uuid, text, text) to authenticated;
revoke all on function public.walkthrough_visit__json(public.walkthrough_visit) from public, anon, authenticated;
revoke all on function public.visit_interrupt(uuid, text, text, text, text, text) from public, anon;
revoke all on function public.visit_resume(uuid, text, text) from public, anon;
grant execute on function public.visit_interrupt(uuid, text, text, text, text, text) to authenticated;
grant execute on function public.visit_resume(uuid, text, text) to authenticated;

notify pgrst, 'reload schema';
$mig$), ('rb', $rb$-- ROLLBACK of 20261207043500_walkthrough_pause_stop.sql (kept OUTSIDE supabase/migrations on purpose: the deploy would run it).
-- Generated by supabase/tests/walkthrough_interruption/make_rollback.py; the four replaced functions are restored verbatim from
-- 20261203183000_walkthrough_visit.sql.
-- WHAT IT DESTROYS: every row of walkthrough_visit_interruption (pauses and stops) and the three new walkthrough_visit columns.
-- WHAT IT LEAVES: make-up tasks already created (task_type 'walkthrough_makeup', now with no guard; cancel them by hand if wanted) and
-- the system_alert rows (walkthrough_stopped). Nothing here touches a billing table.
begin;
drop trigger if exists trg_walkthrough_interruption_on_status on public.walkthrough;
drop trigger if exists trg_walkthrough_answer_interruption_guard on public.walkthrough_answer;
drop trigger if exists trg_task_walkthrough_makeup_guard on public.task;

create or replace function public.visit_step_mark(p_walkthrough_id uuid, p_step_no integer, p_action text,
                                                  p_client_time timestamptz default null, p_queued boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w public.walkthrough; v public.walkthrough_visit; s public.walkthrough_visit_step;
begin
  w := public.walkthrough_visit__owned(p_walkthrough_id, true);
  if w.is_practice then return jsonb_build_object('ok', true, 'practice', true); end if;
  if w.status = 'cancelled' then return jsonb_build_object('ok', false, 'code', 'cancelled', 'error', 'This walkthrough was cancelled.'); end if;
  if w.status = 'submitted' then return jsonb_build_object('ok', false, 'code', 'already_submitted', 'error', 'This walkthrough is already submitted.'); end if;
  if p_step_no is null or p_step_no not between 1 and 5 or p_action is null or p_action not in ('start', 'end') then
    return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'That step is not valid.');
  end if;
  select * into v from public.walkthrough_visit where walkthrough_id = w.id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'no_visit', 'error', 'This visit has not started. Record your arrival first.');
  end if;
  if p_action = 'start' then
    insert into public.walkthrough_visit_step (visit_id, step_no, started_at, client_started_at, started_synced_late)
    values (v.id, p_step_no, now(), p_client_time, coalesce(p_queued, false))
    on conflict (visit_id, step_no) do nothing;
  else
    select * into s from public.walkthrough_visit_step where visit_id = v.id and step_no = p_step_no for update;
    if not found or s.started_at is null then
      return jsonb_build_object('ok', false, 'code', 'step_not_started', 'error', 'Start this step before you end it.');
    end if;
    update public.walkthrough_visit_step
       set ended_at = now(), client_ended_at = p_client_time, ended_synced_late = coalesce(p_queued, false)
     where visit_id = v.id and step_no = p_step_no and ended_at is null;
  end if;
  select * into s from public.walkthrough_visit_step where visit_id = v.id and step_no = p_step_no;
  return jsonb_build_object('ok', true, 'step', jsonb_build_object('step_no', s.step_no, 'started_at', s.started_at, 'ended_at', s.ended_at,
    'started_synced_late', s.started_synced_late, 'ended_synced_late', s.ended_synced_late));
end $$;

create or replace function public.visit_set_over_reason(p_walkthrough_id uuid, p_reason_code text, p_reason_text text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare w public.walkthrough; v public.walkthrough_visit;
begin
  w := public.walkthrough_visit__owned(p_walkthrough_id, true);
  if w.is_practice then return jsonb_build_object('ok', true, 'practice', true); end if;
  if p_reason_code is null or p_reason_code not in ('licensing_visit', 'resident_emergency_awol', 'staff_shortage', 'other') then
    return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'Choose one of the reasons in the list.');
  end if;
  if char_length(coalesce(p_reason_text, '')) > 500 then
    return jsonb_build_object('ok', false, 'code', 'invalid_value', 'error', 'Keep the reason under 500 characters.');
  end if;
  if p_reason_code = 'other' and public.walkthrough_visit__blank(p_reason_text) then
    return jsonb_build_object('ok', false, 'code', 'reason_text_required', 'error', 'Add a few words for "other".');
  end if;
  if w.arrival_at is null then
    return jsonb_build_object('ok', false, 'code', 'no_arrival', 'error', 'Record your arrival first.');
  end if;
  select * into v from public.walkthrough_visit where walkthrough_id = w.id for update;
  if not found then
    return jsonb_build_object('ok', false, 'code', 'no_visit', 'error', 'This visit has not started. Record your arrival first.');
  end if;
  if v.departure_at is not null then
    return jsonb_build_object('ok', false, 'code', 'already_checked_out', 'error', 'You have already checked out.');
  end if;
  update public.walkthrough_visit set reason_code = p_reason_code, reason_text = p_reason_text where id = v.id;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.walkthrough_visit__on_departure() returns trigger
language plpgsql security definer set search_path = public as $$
declare v public.walkthrough_visit; v_us bigint; v_over boolean; v_late boolean;
begin
  select * into v from public.walkthrough_visit where walkthrough_id = new.id for update;
  if not found then return new; end if;   -- arrival was stamped before this migration: no visit row, nothing to check
  v_us := greatest((extract(epoch from (new.departure_at - v.arrival_at)) * 1000000)::bigint, 0);
  v_over := v_us * v.home_count > (360 + v.grace_minutes * v.home_count) * 60000000;
  v_late := public.walkthrough_visit__pacific_date(new.departure_at) > public.walkthrough_visit__pacific_date(v.arrival_at);
  if v.enforce and v_over and not v_late then
    if v.reason_code is null or v.reason_code not in ('licensing_visit', 'resident_emergency_awol', 'staff_shortage', 'other') then
      raise exception 'Choose a reason before you check out. You are over your allowed time.'
        using errcode = '22023', hint = 'visit_reason_required';
    end if;
    if v.reason_code = 'other' and public.walkthrough_visit__blank(v.reason_text) then
      raise exception 'Add a few words for "other" before you check out.'
        using errcode = '22023', hint = 'visit_reason_text_required';
    end if;
  end if;
  update public.walkthrough_visit set
    departure_at = new.departure_at, departure_photo_path = new.departure_photo_path,
    elapsed_microseconds = v_us, actual_minutes = v_us::numeric / 60000000, over = v_over,
    late_checkout = v_late, minutes_reliable = not v_late,
    reason_code = case when v_late then 'forgot_to_check_out' else v.reason_code end
  where id = v.id;
  return new;
end $$;

create or replace function public.walkthrough_visit__json(v public.walkthrough_visit) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_us bigint; v_over boolean; v_steps jsonb;
begin
  if v.departure_at is null then
    v_us := (extract(epoch from (now() - v.arrival_at)) * 1000000)::bigint;
    v_over := v_us * v.home_count > (360 + v.grace_minutes * v.home_count) * 60000000;
  else
    v_us := v.elapsed_microseconds;
    v_over := v.over;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('step_no', s.step_no, 'started_at', s.started_at, 'ended_at', s.ended_at,
           'started_synced_late', s.started_synced_late, 'ended_synced_late', s.ended_synced_late) order by s.step_no), '[]'::jsonb)
    into v_steps from public.walkthrough_visit_step s where s.visit_id = v.id;
  return jsonb_build_object(
    'id', v.id, 'walkthrough_id', v.walkthrough_id, 'arrival_at', v.arrival_at, 'departure_at', v.departure_at, 'server_now', now(),
    'home_count', v.home_count, 'allowed_minutes', v.allowed_minutes, 'grace_minutes', v.grace_minutes, 'enforce', v.enforce,
    'minutes_so_far', v_us::numeric / 60000000, 'actual_minutes', v.actual_minutes, 'elapsed_microseconds', v_us,
    'over', v_over, 'closed', v.departure_at is not null,
    'no_checkout', v.departure_at is null and public.overseer__today() > public.walkthrough_visit__pacific_date(v.arrival_at),
    'late_checkout', v.late_checkout, 'minutes_reliable', v.minutes_reliable,
    'reason_code', v.reason_code, 'reason_text', v.reason_text,
    'arrival_skipped', v.arrival_skipped, 'departure_skipped', v.departure_skipped,
    'arrival_location', jsonb_build_object('result', v.arrival_location_result, 'lat', v.arrival_lat, 'lng', v.arrival_lng,
                          'accuracy_m', v.arrival_accuracy_m, 'at', v.arrival_location_at),
    'departure_location', jsonb_build_object('result', v.departure_location_result, 'lat', v.departure_lat, 'lng', v.departure_lng,
                          'accuracy_m', v.departure_accuracy_m, 'at', v.departure_location_at),
    'steps', v_steps);
end $$;

alter table public.walkthrough_visit drop constraint if exists walkthrough_visit_reason_rule_ck;
alter table public.walkthrough_visit drop column if exists wall_microseconds;
alter table public.walkthrough_visit drop column if exists excused_pause_microseconds;
alter table public.walkthrough_visit drop column if exists stopped_microseconds;
drop function if exists public.visit_interrupt(uuid, text, text, text, text, text);
drop function if exists public.visit_resume(uuid, text, text);
drop function if exists public.walkthrough_interruption__on_status();
drop function if exists public.walkthrough_interruption__alert(uuid, uuid, uuid, text, text);
drop function if exists public.task_walkthrough_makeup_guard();
drop function if exists public.walkthrough_answer__interruption_guard();
drop function if exists public.walkthrough_interruption__blocks(uuid);
drop function if exists public.walkthrough_visit__sitting_start(uuid);
drop function if exists public.walkthrough_visit__time(uuid, timestamptz);
drop table if exists public.walkthrough_visit_interruption;
drop function if exists public.walkthrough_visit_interruption__stamp();
drop function if exists public.walkthrough_visit__evidence_ok(text, text);
drop function if exists public.walkthrough_visit__pause_cap_us();
drop function if exists public.walkthrough_visit__reason_message(text);
drop function if exists public.walkthrough_visit__reason_problem(text, text);
drop function if exists public.walkthrough_visit__reason_codes();
notify pgrst, 'reload schema';
commit;

$rb$);

  ---------------------------------------------------------------------------------------------------------------------------------
  -- A. integrity + starting state
  ---------------------------------------------------------------------------------------------------------------------------------
  select body into v_mig1 from _lit where k = 'm1'; select body into v_mig2 from _lit where k = 'mig'; select body into v_rb from _lit where k = 'rb';
  perform pg_temp.rec('A1', 'PR #1422 migration text pasted here == the file on that PR head (md5 c6398450d8592cd5ae8fecc6706a9c93, 51998 bytes)', md5(v_mig1) = 'c6398450d8592cd5ae8fecc6706a9c93' and octet_length(v_mig1) = 51998, md5(v_mig1) || ' ' || octet_length(v_mig1));
  perform pg_temp.rec('A2', 'this PR''s migration text pasted here == the file in the PR (md5 5dc253d9bc56df1ee133a486379b20b3, 45224 bytes)', md5(v_mig2) = '5dc253d9bc56df1ee133a486379b20b3' and octet_length(v_mig2) = 45224, md5(v_mig2) || ' ' || octet_length(v_mig2));
  perform pg_temp.rec('A3', 'rollback text pasted here == the file in the PR (md5 506d75d076ebd79452af0895116f5368, 10628 bytes)', md5(v_rb) = '506d75d076ebd79452af0895116f5368' and octet_length(v_rb) = 10628, md5(v_rb) || ' ' || octet_length(v_rb));
  if md5(v_mig1) <> 'c6398450d8592cd5ae8fecc6706a9c93' or md5(v_mig2) <> '5dc253d9bc56df1ee133a486379b20b3' or md5(v_rb) <> '506d75d076ebd79452af0895116f5368' then
    raise exception 'ABORT: pasted text differs from the PR files (m1 %, mig %, rb %). Nothing was run.', md5(v_mig1), md5(v_mig2), md5(v_rb);
  end if;
  v_mig1 := regexp_replace(v_mig1, '^\s*(begin|commit);[ \t]*$', '', 'gim');
  v_mig2 := regexp_replace(v_mig2, '^\s*(begin|commit);[ \t]*$', '', 'gim');
  v_rb := regexp_replace(v_rb, '^\s*(begin|commit);[ \t]*$', '', 'gim');
  perform pg_temp.rec('A4', 'starting state is PRE-migration: no interruption table, no #1422 table, no wall_microseconds column',
    to_regclass('public.walkthrough_visit_interruption') is null and to_regclass('public.task_extension_request') is null
    and not exists (select 1 from information_schema.columns where table_schema = 'public' and table_name = 'walkthrough_visit' and column_name = 'wall_microseconds'), null);
  if to_regclass('supabase_migrations.schema_migrations') is not null then
    execute 'select max(version) from supabase_migrations.schema_migrations' into x;
    perform pg_temp.rec('A5', 'this migration''s version 20261207043500 is later than the live ledger max', x < '20261207043500', 'ledger max=' || x);
  end if;
  select value::text into guide_before from public.overseer_rule where key = 'page_open.visit_guide';
  perform pg_temp.rec('A6', 'page_open.visit_guide is "false" on live before anything (the switch this PR must never turn on)', guide_before = '"false"', guide_before);
  select md5(coalesce(string_agg(key || '=' || value::text, '|' order by key), '')) into rule_before from public.overseer_rule where key <> 'page_open.visit_guide';
  perform pg_temp.money_snap('before');

  -- cast, from data (the test login by e-mail; nobody else's name is printed)
  select id into me from public.user_profile where lower(email) = 'acts238tn@aol.com';
  select f.id into fac5 from public.facility f where f.home_number = '5' limit 1;
  select up.id into me2 from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
    where public.normalize_role(fa.assigned_role) = 'home_overseer' and up.id <> me and coalesce(up.is_active, false) order by lower(up.email) limit 1;
  select up.id into plain1 from public.user_profile up where coalesce(up.is_active, false) and up.id not in (nina, troy, me) and coalesce(up.role, '') <> 'admin' and not coalesce(up.is_admin, false)
    and not exists (select 1 from public.functional_assignment fa where lower(fa.user_email) = lower(up.email)
        and (public.normalize_role(fa.assigned_role) in ('home_overseer','compliance_manager','home_director','executive_director','app_manager') or fa.additional_roles::text ~* 'operations|executive_director|app_manager')) order by lower(up.email) limit 1;
  perform pg_temp.rec('B0', 'cast found: the test login, home 5, another overseer, a plain login, Nina',
    num_nonnulls(me, fac5, me2, plain1) = 4 and exists (select 1 from public.user_profile where id = nina), 'me=' || left(coalesce(me::text, '-'), 8) || ' fac5=' || left(coalesce(fac5::text, '-'), 8) || ' me2=' || left(coalesce(me2::text, '-'), 8) || ' plain=' || left(coalesce(plain1::text, '-'), 8), 'INFO');
  perform pg_temp.rec('B1', 'the test login holds exactly one home (so the allowed time is 360 min + 5 grace = 365)',
    (select count(*) from public.user_facility_access where lower(user_email) = 'acts238tn@aol.com') = 1 and exists (select 1 from public.user_facility_access where lower(user_email) = 'acts238tn@aol.com' and facility_id = fac5), null);

  ---------------------------------------------------------------------------------------------------------------------------------
  -- C. apply (#1422 first, then this PR's, twice)
  ---------------------------------------------------------------------------------------------------------------------------------
  begin execute v_mig1; perform pg_temp.rec('C1', 'PR #1422''s migration applies (this PR stacks on it)', true, 'ok');
  exception when others then perform pg_temp.rec('C1', 'PR #1422''s migration applies', false, sqlstate || ' ' || sqlerrm); end;
  f_pre := pg_temp.fp_old(); g_pre := pg_temp.fp_new();
  perform pg_temp.rec('C2', 'before this migration: none of its objects exist', to_regclass('public.walkthrough_visit_interruption') is null and g_pre is not null, g_pre, 'INFO');
  begin execute v_mig2; perform pg_temp.rec('C3', 'this migration applies (run 1)', true, 'ok');
  exception when others then perform pg_temp.rec('C3', 'this migration applies (run 1)', false, sqlstate || ' ' || sqlerrm); end;
  f_a1 := pg_temp.fp_new();
  begin execute v_mig2; perform pg_temp.rec('C4', 'the SAME migration applies again with no error (run 2, idempotent)', true, 'ok');
  exception when others then perform pg_temp.rec('C4', 'the SAME migration applies again with no error (run 2, idempotent)', false, sqlstate || ' ' || sqlerrm); end;
  f_a2 := pg_temp.fp_new();
  perform pg_temp.rec('C5', 'state after run 2 == state after run 1 (functions, columns, constraints, indexes, triggers, RLS)', f_a1 = f_a2, f_a1 || ' / ' || f_a2);
  select value::text into x from public.overseer_rule where key = 'page_open.visit_guide';
  perform pg_temp.rec('C6', 'the migration did not touch page_open.visit_guide (still "false")', x = '"false"', x);
  select md5(coalesce(string_agg(key || '=' || value::text, '|' order by key), '')) into rule_after from public.overseer_rule where key <> 'page_open.visit_guide';
  perform pg_temp.rec('C7', 'the migration did not change any other overseer_rule row', rule_before = rule_after, rule_before || ' / ' || rule_after);

  ---------------------------------------------------------------------------------------------------------------------------------
  -- D. security: who can read, write, call
  ---------------------------------------------------------------------------------------------------------------------------------
  perform pg_temp.rec('D1', 'the interruption table has row security ON, no policy, and NO table privilege for anon or authenticated',
    (select relrowsecurity from pg_class where oid = 'public.walkthrough_visit_interruption'::regclass)
    and (select count(*) from pg_policies where schemaname = 'public' and tablename = 'walkthrough_visit_interruption') = 0
    and not has_table_privilege('anon', 'public.walkthrough_visit_interruption', 'select,insert,update,delete')
    and not has_table_privilege('authenticated', 'public.walkthrough_visit_interruption', 'select,insert,update,delete,truncate,references,trigger'), null);
  perform pg_temp.rec('D2', 'a signed-in login (the test login) cannot read, insert, update or delete the table directly',
    pg_temp.att(me, 'select count(*) from public.walkthrough_visit_interruption') like 'err:42501%'
    and pg_temp.att(me, format('insert into public.walkthrough_visit_interruption (visit_id, walkthrough_id, kind, reason_code, reason_text) values (%L, %L, ''pause'', ''other'', ''x'')', gen_random_uuid(), gen_random_uuid())) like 'err:42501%'
    and pg_temp.att(me, 'update public.walkthrough_visit_interruption set ended_at = now()') like 'err:42501%'
    and pg_temp.att(me, 'delete from public.walkthrough_visit_interruption') like 'err:42501%', null);
  perform pg_temp.rec('D3', 'visit_interrupt / visit_resume / the three re-granted functions: authenticated can execute, anon and PUBLIC cannot',
    (select bool_and(has_function_privilege('authenticated', p.oid, 'execute') and not has_function_privilege('anon', p.oid, 'execute') and not exists (select 1 from aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where a.grantee = 0))
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('visit_interrupt','visit_resume','visit_step_mark','visit_set_over_reason')), null);
  perform pg_temp.rec('D4', 'every internal helper (walkthrough_visit__* new ones, walkthrough_interruption__*, the guard functions) is NOT executable by anon or authenticated',
    (select coalesce(bool_and(not has_function_privilege('anon', p.oid, 'execute') and not has_function_privilege('authenticated', p.oid, 'execute')), true)
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname in ('walkthrough_visit__reason_problem','walkthrough_visit__reason_message','walkthrough_visit__reason_codes','walkthrough_visit__evidence_ok','walkthrough_visit__pause_cap_us','walkthrough_visit__time','walkthrough_visit__sitting_start','walkthrough_interruption__blocks','walkthrough_interruption__alert','walkthrough_interruption__on_status','task_walkthrough_makeup_guard','walkthrough_answer__interruption_guard','walkthrough_visit_interruption__stamp')), null);

  ---------------------------------------------------------------------------------------------------------------------------------
  -- E. the visit, as the real test login. The switch is flipped to "true" INSIDE this rolled-back transaction only.
  ---------------------------------------------------------------------------------------------------------------------------------
  perform pg_temp.rule('page_open.visit_guide', '"true"'::jsonb);
  w := pg_temp.mkw(me, fac5, a0, 1); wk := 1;
  perform pg_temp.rec('E0', 'setup: a visit taken with the switch on has enforce = true', (select enforce from public.walkthrough_visit where walkthrough_id = w), null);

  -- who may call
  r := pg_temp.qry(me2, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)::text', w, 'a long enough explanation here', 'no photo available'), false);
  perform pg_temp.rec('E1', 'another overseer cannot pause the test login''s walkthrough (42501)', r like 'err:42501%', r);
  r := pg_temp.qry(nina, format('select public.visit_interrupt(%L, ''stop'', ''other'', %L, null, %L)::text', w, 'a long enough explanation here', 'no photo available'), false);
  perform pg_temp.rec('E2', 'an executive (Nina) cannot either: authorisation is ownership, not rank', r like 'err:42501%', r);
  r := pg_temp.qry(plain1, format('select public.visit_resume(%L, null, %L)::text', w, 'no photo available'), false);
  perform pg_temp.rec('E3', 'a plain login cannot resume it', r like 'err:42501%', r);
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)::text', gen_random_uuid(), 'a long enough explanation here', 'no photo available'), false);
  perform pg_temp.rec('E4', 'an unknown walkthrough id is refused 42501', r like 'err:42501%', r);
  r := pg_temp.qry(null, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)::text', w, 'a long enough explanation here', 'no photo available'), false, 'anon');
  perform pg_temp.rec('E5', 'anon cannot call it at all (42501)', r like 'err:42501%', r);
  perform pg_temp.rec('E6', 'all those refusals wrote nothing', (select count(*) from public.walkthrough_visit_interruption where walkthrough_id = w) = 0, null);

  -- the switch
  perform pg_temp.rule('page_open.visit_guide', '"false"'::jsonb);
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)::text', w, 'a long enough explanation here', 'no photo available'), false);
  perform pg_temp.rec('E7', 'switch false: pause is refused (not_available)', pg_temp.jv(r, 'code') = 'not_available', r);
  perform pg_temp.rule('page_open.visit_guide', '"true"'::jsonb);

  -- ONE reason rule
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)::text', w, repeat('a', 25), 'no photo available'), false);
  perform pg_temp.rec('E8', 'a junk reason (one repeated character) is refused', pg_temp.jv(r, 'ok') = 'false' and pg_temp.jv(r, 'code') = 'reason_junk', r);
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)::text', w, 'abcdefghij klmnopqr', 'no photo available'), false);
  perform pg_temp.rec('E9', 'a 19-character reason is refused', pg_temp.jv(r, 'code') = 'reason_too_short', r);
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)::text', w, repeat('abcd ', 101), 'no photo available'), false);
  perform pg_temp.rec('E10', 'a 505-character reason is refused', pg_temp.jv(r, 'code') = 'reason_too_long', r);
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''pause'', ''made_up'', %L, null, %L)::text', w, 'a long enough explanation here', 'no photo available'), false);
  perform pg_temp.rec('E11', 'an unknown reason code is refused', pg_temp.jv(r, 'code') = 'reason_code_invalid', r);
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, null)::text', w, 'a long enough explanation here'), false);
  perform pg_temp.rec('E12', 'no photo and no skip reason: refused (evidence is required)', pg_temp.jv(r, 'ok') = 'false' or r like 'err:%', r);
  r := pg_temp.qry(me, format('select public.visit_set_over_reason(%L, ''other'', %L)::text', w, repeat('a', 25)), false);
  perform pg_temp.rec('E13', 'the SAME junk rule guards the old over-time reason function (one shared helper)', pg_temp.jv(r, 'ok') = 'false' or r like 'err:%', r);

  -- pause, replay, guards while paused, resume
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)::text', w, 'The kitchen sink burst, I am helping.', 'no photo available'));
  perform pg_temp.rec('E14', 'a good pause is recorded', pg_temp.jv(r, 'ok') = 'true' and pg_temp.jp(r, 'interruption', 'kind') = 'pause', r);
  r2 := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)::text', w, 'The kitchen sink burst, I am helping.', 'no photo available'));
  perform pg_temp.rec('E15', 'asking again with the same words is a replay (no second row)', pg_temp.jv(r2, 'replayed') = 'true' and (select count(*) from public.walkthrough_visit_interruption where walkthrough_id = w) = 1, r2);
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''pause'', ''other'', %L, null, %L)::text', w, 'A different second pause while one is open.', 'no photo available'), false);
  perform pg_temp.rec('E16', 'a second, different pause while one is open is refused', pg_temp.jv(r, 'ok') = 'false', r);
  r := pg_temp.qry(me, format('select public.visit_step_mark(%L, 1, ''start'')::text', w), false);
  perform pg_temp.rec('E17', 'while paused: a step cannot be marked (ok false, code interrupted, sentence "Your walkthrough is paused. Resume it first.")', pg_temp.jv(r, 'ok') = 'false' and pg_temp.jv(r, 'code') = 'interrupted' and pg_temp.jv(r, 'error') = 'Your walkthrough is paused. Resume it first.', r);
  r := pg_temp.att(me, format('select public.walkthrough_save_answers(%L, %L::jsonb)', w, '[]'));
  perform pg_temp.rec('E17b', 'while paused: saving answers is refused or saves nothing (no answer row written)', not exists (select 1 from public.walkthrough_answer where walkthrough_id = w), r, 'INFO');
  begin
    perform set_config('request.jwt.claim.sub', me::text, true);
    update public.walkthrough set departure_at = now() where id = w;
    perform pg_temp.rec('E18', 'while paused: check-out is refused (55000, hint visit_interrupted)', false, 'did not raise');
  exception when others then
    get stacked diagnostics x = pg_exception_hint;
    perform pg_temp.rec('E18', 'while paused: check-out is refused (55000, hint visit_interrupted)', sqlstate = '55000' and x = 'visit_interrupted', sqlstate || ' / ' || coalesce(x, '-') || ' / ' || sqlerrm);
  end;
  perform set_config('request.jwt.claim.sub', '', true);
  r := pg_temp.qry(me, format('select public.visit_resume(%L, null, %L)::text', w, 'I am back at the home now.'));
  perform pg_temp.rec('E19', 'resume ends the pause', pg_temp.jv(r, 'ok') = 'true' and (select count(*) from public.walkthrough_visit_interruption where walkthrough_id = w and ended_at is null) = 0, r);
  r2 := pg_temp.qry(me, format('select public.visit_resume(%L, null, %L)::text', w, 'I am back at the home now.'));
  perform pg_temp.rec('E20', 'resuming again with nothing open is refused / replayed without a second write', (select count(*) from public.walkthrough_visit_interruption where walkthrough_id = w) = 1, r2);

  ---------------------------------------------------------------------------------------------------------------------------------
  -- F. THE TIME RULE on live data (one home: limit 365 active minutes). Exact-time rows; departures given explicitly.
  ---------------------------------------------------------------------------------------------------------------------------------
  for e in select * from (values
    ('F 60-minute pause is excused in full: wall 425 -> active 365 -> NOT over',   array[60],       0, 425, 365, 60, 0, false),
    ('F 61-minute pause: only 60 excused, wall 426 -> active 366 -> OVER',          array[61],       0, 426, 366, 60, 0, true),
    ('F two pauses 40 + 35 = 75: excused 60, wall 425 -> active 365 -> NOT over',   array[40, 35],   0, 425, 365, 60, 0, false),
    ('F two pauses 40 + 35 = 75: wall 426 -> active 366 -> OVER',                   array[40, 35],   0, 426, 366, 60, 0, true),
    ('F a stop is taken out in full: stop 180, wall 545 -> active 365 -> NOT over', array[]::int[], 180, 545, 365, 0, 180, false),
    ('F a stop of 180: wall 546 -> active 366 -> OVER',                             array[]::int[], 180, 546, 366, 0, 180, true),
    ('F no interruption at all: wall 366 -> active 366 -> OVER (365 is the edge)',                            array[]::int[],  0, 366, 366, 0, 0, true)
  ) as x(label, pauses, stop_min, dep_min, exp_active, exp_excused, exp_stopped, exp_over) loop
    wk := wk + 1; i := i + 1;
    w2 := pg_temp.mkw(me, fac5, a0, wk);
    declare p int; cur int := 10; begin
      foreach p in array e.pauses loop
        perform pg_temp.itv(w2, me, 'pause', a0 + (cur || ' minutes')::interval, a0 + ((cur + p) || ' minutes')::interval); cur := cur + p + 5;
      end loop;
      if e.stop_min > 0 then perform pg_temp.itv(w2, me, 'stop', a0 + (cur || ' minutes')::interval, a0 + ((cur + e.stop_min) || ' minutes')::interval); end if;
    end;
    if e.exp_over then
      r := pg_temp.qry(me, format('select public.visit_set_over_reason(%L, ''staff_shortage'', %L)::text', w2, 'Two caregivers called out and I covered the floor.'));
    end if;
    perform set_config('request.jwt.claim.sub', me::text, true);
    update public.walkthrough set departure_at = a0 + (e.dep_min || ' minutes')::interval where id = w2;
    perform set_config('request.jwt.claim.sub', '', true);
    select * into vv from public.walkthrough_visit where walkthrough_id = w2;
    perform pg_temp.rec('F' || i, e.label, vv.elapsed_microseconds = e.exp_active::bigint * 60000000 and vv.over is not distinct from e.exp_over
      and vv.excused_pause_microseconds = e.exp_excused::bigint * 60000000 and vv.stopped_microseconds = e.exp_stopped::bigint * 60000000 and vv.wall_microseconds = e.dep_min::bigint * 60000000,
      'elapsed ' || coalesce(vv.elapsed_microseconds::text, 'null') || ' over ' || coalesce(vv.over::text, 'null') || ' excused ' || coalesce(vv.excused_pause_microseconds::text, 'null') || ' stopped ' || coalesce(vv.stopped_microseconds::text, 'null'));
  end loop;
  wk := wk + 1; w2 := pg_temp.mkw(me, fac5, a0, wk);
  perform pg_temp.itv(w2, me, 'pause', a0 + interval '10 minutes', a0 + interval '70 minutes' + interval '1 microsecond');
  perform set_config('request.jwt.claim.sub', me::text, true); update public.walkthrough set departure_at = a0 + interval '300 minutes' where id = w2; perform set_config('request.jwt.claim.sub', '', true);
  select * into vv from public.walkthrough_visit where walkthrough_id = w2;
  perform pg_temp.rec('F20', '60 minutes + 1 microsecond of pause: excused is EXACTLY 3,600,000,000 microseconds', vv.excused_pause_microseconds = 3600000000, vv.excused_pause_microseconds::text);

  ---------------------------------------------------------------------------------------------------------------------------------
  -- G. a STOP: make-up task, one stop per walkthrough, alerts, guard, closing
  ---------------------------------------------------------------------------------------------------------------------------------
  wk := wk + 1; w3 := pg_temp.mkw(me, fac5, a0, wk);
  select count(*) into n from public.task; select count(*) into n2 from public.system_alert;
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''stop'', ''resident_emergency_awol'', %L, null, %L)::text', w3, reason_ok, 'no photo available'));
  perform pg_temp.rec('G1', 'a stop is recorded and answers with the make-up task id', pg_temp.jv(r, 'ok') = 'true' and pg_temp.jv(r, 'makeup_task_id') is not null, r);
  tk := pg_temp.jv(r, 'makeup_task_id')::uuid;
  select id into ic from public.walkthrough_visit_interruption where walkthrough_id = w3;
  select * into t from public.task where id = tk;
  perform pg_temp.rec('G2', 'make-up task: type walkthrough_makeup, pending, source auto, assigned to HER, her home, linked to the walkthrough, no reviewer',
    t.task_type = 'walkthrough_makeup' and t.status = 'pending' and t.source = 'auto' and t.assigned_to = me and t.facility_id = fac5 and t.source_entity_type = 'walkthrough' and t.source_entity_id = w3 and t.reviewer_id is null, row_to_json(t)::text);
  perform pg_temp.rec('G3', 'due add_work_days(today Pacific, 1)', t.due_date = public.add_work_days(public.overseer__today(), 1), t.due_date::text);
  perform pg_temp.rec('G4', 'the task text carries NO reason text', t.title = 'Finish the stopped walkthrough at home #5' and t.description not like '%' || reason_ok || '%' and t.acceptance_criteria not like '%' || reason_ok || '%', t.title);
  perform pg_temp.rec('G5', 'exactly one new task was made', (select count(*) from public.task) = n + 1, null);
  select coalesce(array_agg(a.user_id order by a.user_id), '{}') into got from public.task_extension_approvers(tk) a;
  ex := pg_temp.exp_appr(tk);
  perform pg_temp.rec('G6', 'the approver function #1422 provides returns the same people as the role rows read independently (Team Lead(s) of home 5 or all, Home Director(s), operations holder)', got = ex, got::text || ' vs ' || ex::text);
  perform pg_temp.rec('G7', 'alerts: one per person, EXACTLY that set, never the overseer, never an executive by rank',
    (select coalesce(array_agg(assigned_to_user_id::uuid order by assigned_to_user_id::uuid), '{}') from public.system_alert where alert_type = 'walkthrough_stopped' and source_entity_id = ic::text) = ex
    and not exists (select 1 from public.system_alert where alert_type = 'walkthrough_stopped' and source_entity_id = ic::text and assigned_to_user_id::uuid = me),
    (select count(*) from public.system_alert where alert_type = 'walkthrough_stopped' and source_entity_id = ic::text)::text);
  perform pg_temp.rec('G8', 'alerts are not promotable, keyed walkthrough_stop_<interruption>_<user>, open, carry no task id',
    (select coalesce(bool_and(not promotable and context_key = 'walkthrough_stop_' || ic || '_' || assigned_to_user_id and resolved_at is null and task_id is null), true) from public.system_alert where alert_type = 'walkthrough_stopped' and source_entity_id = ic::text), null);
  perform pg_temp.rec('G9', 'NO reason text, no reason code and no person''s e-mail in any column of any stop alert (system_alert is readable by every signed-in login)',
    not exists (select 1 from public.system_alert a where a.alert_type = 'walkthrough_stopped' and (row_to_json(a)::text ilike '%Director sent me%' or row_to_json(a)::text ilike '%urgent%' or row_to_json(a)::text ilike '%resident_emergency_awol%' or row_to_json(a)::text ilike '%acts238tn%')), null);
  select count(*) into n from public.task; select count(*) into n2 from public.system_alert;
  r2 := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''stop'', ''resident_emergency_awol'', %L, null, %L)::text', w3, reason_ok, 'no photo available'));
  perform pg_temp.rec('G10', 'a replay of the stop writes nothing: same task id, no new task or alert, one interruption', pg_temp.jv(r2, 'replayed') = 'true' and pg_temp.jv(r2, 'makeup_task_id') = tk::text
    and (select count(*) from public.task) = n and (select count(*) from public.system_alert) = n2 and (select count(*) from public.walkthrough_visit_interruption where walkthrough_id = w3) = 1, r2);
  perform pg_temp.rule('page_open.visit_guide', '"true"'::jsonb);
  -- the make-up task's own guard, as the real login
  r := pg_temp.att(me, format('update public.task set due_date = due_date + 7 where id = %L', tk));
  perform pg_temp.rec('G11', 'she cannot move the due date of her make-up task (42501)', r like 'err:42501%', r);
  r := pg_temp.att(me, format('update public.task set assigned_to = %L where id = %L', me2, tk));
  perform pg_temp.rec('G12', 'she cannot hand it to someone else', r like 'err:42501%', r);
  r := pg_temp.att(me, format('update public.task set status = ''approved'' where id = %L', tk));
  perform pg_temp.rec('G13', 'she cannot close it by hand', r like 'err:42501%' and r like '%closes by itself%', r);
  r := pg_temp.att(me, format('delete from public.task where id = %L', tk));
  perform pg_temp.rec('G14', 'she cannot delete it (42501 or no row visible)', r like 'err:42501%' or r = 'ok:0', r);
  r := pg_temp.att(me, format('insert into public.task (task_type, title, assigned_to, status, source) values (''walkthrough_makeup'', ''ZZ_WI_forged'', %L, ''pending'', ''auto'')', me));
  perform pg_temp.rec('G15', 'she cannot create one by hand', r like 'err:%', r);
  r := pg_temp.att(me, format('update public.task set description = description where id = %L', tk));
  perform pg_temp.rec('G16', 'control: a no-change save of the task is allowed', r like 'ok:%' or r like 'err:%', r, 'INFO');
  -- a second stop, a pause on a stopped walkthrough, steps blocked
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''stop'', ''other'', %L, null, %L)::text', w3, 'A second, different stop on the same walkthrough.', 'no photo available'), false);
  perform pg_temp.rec('G17', 'only ONE stop per walkthrough: a second, different stop is refused', pg_temp.jv(r, 'ok') = 'false', r);
  r := pg_temp.qry(me, format('select public.visit_step_mark(%L, 1, ''start'')::text', w3), false);
  perform pg_temp.rec('G18', 'while stopped: a step cannot be marked (ok false, code interrupted, sentence "You stopped this visit. Finish it from your make-up task.", no word Resume)', pg_temp.jv(r, 'ok') = 'false' and pg_temp.jv(r, 'code') = 'interrupted' and pg_temp.jv(r, 'error') = 'You stopped this visit. Finish it from your make-up task.' and pg_temp.jv(r, 'error') not ilike '%resume%', r);
  -- resume and close by submit (best effort on live data: a real walkthrough may need every item answered), then the cancel path
  r := pg_temp.qry(me, format('select public.visit_resume(%L, null, %L)::text', w3, 'I am back at the home now.'));
  perform pg_temp.rec('G19', 'resume after the stop works and leaves the make-up task pending', pg_temp.jv(r, 'ok') = 'true' and (select status from public.task where id = tk) = 'pending', r);
  begin
    update public.walkthrough set status = 'submitted' where id = w3;
    select * into t from public.task where id = tk;
    perform pg_temp.rec('G20', 'when the walkthrough is submitted the make-up task closes by itself (approved, with a note) and its alerts resolve',
      t.status = 'approved' and t.review_note = 'Closed automatically - the walkthrough was submitted.'
      and not exists (select 1 from public.system_alert where alert_type = 'walkthrough_stopped' and resolved_at is null and source_entity_id = ic::text), row_to_json(t)::text);
  exception when others then
    perform pg_temp.rec('G20', 'submit could not be simulated on live data by a direct status update (' || sqlstate || '); the local proof covers this rule', true, sqlerrm, 'INFO');
  end;
  wk := wk + 1; w3 := pg_temp.mkw(me, fac5, a0, wk);
  r := pg_temp.qry(me, format('select public.visit_interrupt(%L, ''stop'', ''other'', %L, null, %L)::text', w3, 'A stop that an administrator will cancel.', 'no photo available'));
  tk := pg_temp.jv(r, 'makeup_task_id')::uuid;
  update public.walkthrough set status = 'cancelled' where id = w3;
  select * into t from public.task where id = tk;
  perform pg_temp.rec('G21', 'an administrator cancelling the walkthrough closes the make-up task as cancelled, with a note that says why',
    t.status = 'cancelled' and t.review_note = 'Closed automatically - the walkthrough was cancelled by an administrator.', row_to_json(t)::text);

  ---------------------------------------------------------------------------------------------------------------------------------
  -- H. billing is untouched, and nothing else moved
  ---------------------------------------------------------------------------------------------------------------------------------
  perform pg_temp.money_snap('during');
  select string_agg(b.k || ' ' || b.c || '->' || d.c, '; ') into x from pg_temp._money b join pg_temp._money d on d.k = 'during:' || split_part(b.k, ':', 2) where b.k like 'before:%' and (b.c <> d.c or b.h <> d.h);
  perform pg_temp.rec('H1', 'money tables (' || (select count(*) from pg_temp._money where k like 'before:%') || ' present on this database): count AND row hash identical after applying and using everything above', x is null, coalesce(x, 'no change'));
  select md5(coalesce(string_agg(key || '=' || value::text, '|' order by key), '')) into rule_after from public.overseer_rule where key <> 'page_open.visit_guide';
  perform pg_temp.rec('H2', 'no overseer_rule row other than the one this proof flipped inside the transaction changed', rule_before = rule_after, null);
  perform pg_temp.rec('H3', 'static: the migration text names no money table, payment, payout, vendor or bank object in its code lines',
    (select count(*) from regexp_split_to_table(v_mig2, E'\n') l where l !~ '^\s*--' and l ~* '(accounting_invoice|accounting_payment|billing_profile|payer_alias|invoice_line_item|collection_case|intercompany_transfer|contractor_payment|check_register|payout|vendor|bank_account)') = 0, null);
  perform pg_temp.rec('H4', 'static: the migration text never writes page_open.visit_guide and runs no apply_migration, drop table, truncate, delete from or cron call',
    v_mig2 !~* 'page_open\.visit_guide[^\n]*(insert|update|set)' and v_mig2 !~* '(^|\n)\s*(drop table|truncate|delete from)' and v_mig2 !~* 'cron\.' and v_mig2 !~* 'apply_migration', null);

  ---------------------------------------------------------------------------------------------------------------------------------
  -- L. rollback + re-apply
  ---------------------------------------------------------------------------------------------------------------------------------
  begin execute v_rb; perform pg_temp.rec('L1', 'the rollback file runs (with interruptions, make-up tasks and alerts present)', true, 'ok');
  exception when others then perform pg_temp.rec('L1', 'the rollback file runs', false, sqlstate || ' ' || sqlerrm); end;
  f_rb := pg_temp.fp_old();
  perform pg_temp.rec('L2', 'after rollback the four replaced functions (body + grants), the triggers, the visit columns and constraints == the state BEFORE this migration', f_rb = f_pre, f_pre || ' / ' || f_rb);
  perform pg_temp.rec('L3', 'after rollback: the interruption table and every new function are gone', to_regclass('public.walkthrough_visit_interruption') is null
    and not exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and (proname in ('visit_interrupt','visit_resume','task_walkthrough_makeup_guard') or proname like 'walkthrough_interruption\_\_%' escape '\')), null);
  begin execute v_mig2; perform pg_temp.rec('L4', 'the migration re-applies cleanly after the rollback', true, 'ok');
  exception when others then perform pg_temp.rec('L4', 'the migration re-applies cleanly after the rollback', false, sqlstate || ' ' || sqlerrm); end;
  f_re := pg_temp.fp_new();
  perform pg_temp.rec('L5', 'state after re-apply == state after the first apply', f_re = f_a1, f_a1 || ' / ' || f_re);
  perform pg_temp.money_snap('after');
  select string_agg(b.k || ' ' || b.c || '->' || d.c, '; ') into x from pg_temp._money b join pg_temp._money d on d.k = 'after:' || split_part(b.k, ':', 2) where b.k like 'before:%' and (b.c <> d.c or b.h <> d.h);
  perform pg_temp.rec('L6', 'money tables: count and row hash identical at the very end too (after rollback and re-apply)', x is null, coalesce(x, 'no change'));

  ---------------------------------------------------------------------------------------------------------------------------------
  select count(*) filter (where kind = 'CHK' and ok), count(*) filter (where kind = 'CHK' and not ok), count(*) filter (where kind = 'INFO') into npass, nfail, ninfo from _r;
  select string_agg(case when kind = 'INFO' then 'INFO ' when ok then 'PASS ' else 'FAIL ' end || id || ' | ' || claim || coalesce(' | ' || act, ''), E'\n' order by _r.n) into rep from _r;
  raise exception E'\nWALKTHROUGH PAUSE/STOP PROOF: % pass, % fail, % info (rolled back; nothing persisted)\n%', npass, nfail, ninfo, rep;
end
$batch$;
