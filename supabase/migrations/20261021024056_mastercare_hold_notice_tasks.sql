-- MasterCare Long-Term hold notice tasks (task_type = 'mastercare_hold_notice').
--
-- Replaces the old automatic 48-hour email (hold-notification-check, now 410)
-- with a TASK that a person acts on. NOTHING in this file sends email. The
-- email itself will be sent only by the separate send-hold-notice edge
-- function, and only when a person clicks Send.
--
-- What this adds:
--
--   0. Settings (app_config):
--        hold_notice_assignees       the three people who get a copy
--        hold_notice_escalate_to     who an overdue copy escalates to (Nina);
--                                    her own copy escalates to the app_manager
--        hold_notice_go_live_at      only holds that START at/after this time
--                                    are ever touched (fixed at this file's
--                                    version time, UTC)
--        hold_notice_from            sender + reply-to for the send function
--        hold_notice_allowed_domain  the only recipient domain allowed
--      and payer_alias.hold_notification_email -> coc@mastercareplan.com on
--      the two MasterCare rows ONLY (no other column, no other row).
--
--   1. resident_hold_event.notification_method ('crm' | 'by_hand', nullable),
--      notification_claimed_at and return_notification_claimed_at (when a
--      send claimed the notice). notification_sent / notification_sent_at keep
--      meaning "MasterCare notified" (the 48-hour leave notice).
--      notification_sent = true with notification_sent_at still NULL means "a
--      send has claimed this hold and has not confirmed yet". A claim older
--      than 15 minutes is treated as dead: Skip and Mark notified may take it
--      over. A younger one is "a send is in progress" and is refused. A claim
--      time in the future (only possible by a direct edit) counts as dead.
--
--   2. Partial UNIQUE index (source_entity_id, assigned_to) for this task
--      type: one copy per hold per person, ever (closed copies included).
--
--   3. Rules, in one place:
--        hold_notice_check(hold, kind, now) — eligibility, shared by the
--          generator and the send function:
--          both kinds: hold exists; hold_start >= go-live; payer (the hold's
--            own payer_alias_id, else its billing profile's) is MasterCare
--            LONG-TERM. Recuperative is refused by name.
--          leave:  status 'active', notification_sent false, out 48h or more,
--                  reason in the alias's notify_for_hold_reasons (empty list =
--                  the default ER / hospital / SNF list, as the old code did),
--                  and the notice was not skipped.
--          return: status 'returned', leave notice confirmed
--                  (notification_sent AND notification_sent_at),
--                  return_notification_sent false.
--        hold_notice_recipient(hold) — the address, read from
--          payer_alias.hold_notification_email only. Refused when blank, not
--          one plain address, local part "billing", or a domain other than
--          hold_notice_allowed_domain.
--
--   4. generate_hold_notice_tasks(p_dry_run default true, p_now default now())
--      One copy per assignee for each hold that passes the leave check and
--      has no closed copy. High priority, due the Pacific date of
--      hold_start + 72h. assigned_by = the active app_manager. reviewer_id =
--      hold_notice_escalate_to (Nina), except Nina's own copy, where it is
--      the app_manager: task-reminder-sweep escalates to reviewer_id. Each
--      copy gets a system_alert (task_id set) so the existing morning digest
--      tells the assignee (staff only, never MasterCare). NOT scheduled here.
--
--   5. Guard on task (BEFORE INSERT / UPDATE / DELETE, this type only):
--        - created only by the generator; never deleted;
--        - type, hold, assignee never change; reviewer, assigner, due date,
--          resident, home, priority, source, title, description and
--          acceptance criteria change only from these functions;
--        - never 'submitted' / 'rework' (no review queue, no Mark done);
--        - 'approved' only from Send (hold_notice_record_sent) or Mark
--          MasterCare notified, and only once the hold shows
--          notification_sent AND notification_sent_at;
--        - 'cancelled' only from Skip, the hold-ended trigger, or the
--          sibling close;
--        - a closed copy never reopens.
--      Those paths set the transaction-local flag app.hold_notice_rpc (the
--      legal_case_rpc pattern) and restore it afterwards.
--
--   6. Sibling close (cash-envelope pattern): one copy approved/cancelled
--      closes every other open copy the same way, same review_note, one
--      task_event each, alerts resolved. Runs once per close (the nested
--      firing is skipped), so every event names the real closer.
--
--   7. Hold-ended trigger on resident_hold_event: when a hold leaves
--      'active' or is deleted and NO notice was claimed or sent, its open
--      copies are cancelled and, if any were, one resident note "Hold ended
--      before MasterCare notice was sent." is added. If a send has claimed
--      the hold, the copies are left for the send to close. It reads the hold
--      and NEVER writes it, so it cannot change billing (status / hold_end).
--      If it fails, the hold change still goes through and an alert is
--      raised for the executive director.
--
--   8. People (assignees + is_role_admin only; SECURITY DEFINER, fixed
--      search_path):
--        hold_notice_skip(task_id, reason) — reason required; refused once a
--          send has claimed the hold; closes every copy as cancelled; sends
--          nothing; resident note.
--        hold_notice_mark_by_hand(hold_id) — stamps the hold
--          (notification_sent, _at, method 'by_hand'); also recovers a claim
--          that never confirmed; closes every copy as approved; resident note.
--
--   9. For the send function only (service_role; not callable by logins).
--      Rules for the caller (send-hold-notice, PR 2):
--        - check the caller's login and permission itself (claim does not);
--        - claim, then send, then record_sent;
--        - call release ONLY when the send definitely did not happen (failed
--          before the request reached the mail provider, or the provider
--          refused it); never after a timeout or any accepted response;
--        - if record_sent fails, retry record_sent, never the send, and stop
--          retrying within 10 minutes of the claim (at 15 minutes a person may
--          take the claim over). record_sent is safe to repeat: once recorded
--          it returns 0 instead of an error.
--        hold_notice_claim(hold, kind)    lock, check, recipient check, then
--                                         the conditional stamp
--                                         (... = true where ... = false).
--                                         'ok' or 'refused: <why>'.
--        hold_notice_release(hold, kind)  undo an unconfirmed claim after a
--                                         failed send; if the hold has ended
--                                         meanwhile, the open copies are
--                                         cancelled as the hold-ended trigger
--                                         would.
--        hold_notice_record_sent(hold, kind, actor, to, from)
--                                         confirm: set the _at time
--                                         (+ method 'crm'), close the copies
--                                         as approved naming who sent it, To
--                                         and From, and add a resident note.
--
--  10. resolve_alert_tasks() (existing, cron promote-alerts-to-tasks): same
--      text as live plus one filter so resolving a notice alert in the Alert
--      Center never tries to cancel a notice task (the guard would refuse it
--      and fail the whole daily job).
--
-- Known gaps (recorded, not changed here; separate job):
--   - resident_hold_event, payer_alias and app_config have an open
--     authenticated_all RLS policy: any signed-in login can edit them
--     directly, including these settings (e.g. add themselves to
--     hold_notice_assignees, or break the go-live value so the generator
--     and Skip/Mark refuse for everyone) and the notice flags.
--   - discharge files live in the PUBLIC bucket resident-documents.
--
-- Billing: no billing table or column is written. payer_alias changes only
-- hold_notification_email on two rows. invoice_email and
-- wrap_packet_submission_email are not touched.

-- ── 0. settings + recipient change ──────────────────────────────────────────
insert into public.app_config (key, value) values
  ('hold_notice_assignees',
   '115f6bc1-ba33-400d-9dc2-c4a0e1c842e0,4e2c7f9b-da59-41a4-80e8-711fcaf3c0de,7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
  ('hold_notice_escalate_to', '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0'),
  ('hold_notice_go_live_at', '2026-10-21T02:40:56Z'),
  ('hold_notice_from', 'Resident Services <residentservices@inbox.sacseniorcarecrm.com>'),
  ('hold_notice_allowed_domain', 'mastercareplan.com')
on conflict (key) do nothing;

do $$
declare
  v_n integer;
begin
  update public.payer_alias
     set hold_notification_email = 'coc@mastercareplan.com'
   where id in ('70391de7-21d5-4c81-b4b4-7f87b6a7b02b',   -- MasterCare Long-Term
                '4ed10c09-bb96-4097-a3a7-c1602e15a875')   -- MasterCare Recuperative
     and canonical in ('mastercare_long_term', 'mastercare_recuperative');
  get diagnostics v_n = row_count;
  if v_n <> 2 then
    raise exception 'Expected to update exactly 2 MasterCare payer_alias rows, updated %', v_n;
  end if;
end;
$$;

-- ── 1. how MasterCare was notified ──────────────────────────────────────────
alter table public.resident_hold_event
  add column if not exists notification_method text;

alter table public.resident_hold_event
  add column if not exists notification_claimed_at timestamptz;
alter table public.resident_hold_event
  add column if not exists return_notification_claimed_at timestamptz;

alter table public.resident_hold_event
  drop constraint if exists resident_hold_event_notification_method_check;
alter table public.resident_hold_event
  add constraint resident_hold_event_notification_method_check
  check (notification_method is null or notification_method in ('crm', 'by_hand'));

-- ── 2. one copy per hold per person ─────────────────────────────────────────
create unique index if not exists uq_task_mastercare_hold_notice_once
  on public.task (source_entity_id, assigned_to)
  where task_type = 'mastercare_hold_notice';

-- ── 3. helpers + rules ──────────────────────────────────────────────────────
create or replace function public.hold_notice_go_live()
returns timestamptz
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select nullif(btrim(c.value), '')::timestamptz
    from public.app_config c
   where c.key = 'hold_notice_go_live_at';
$$;

create or replace function public.hold_notice_assignee_ids()
returns uuid[]
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select coalesce(array_agg(btrim(x)::uuid) filter (where btrim(x) <> ''), '{}')
    from unnest(string_to_array(coalesce(
      (select c.value from public.app_config c where c.key = 'hold_notice_assignees'), ''), ',')) x;
$$;

-- The three assignees (active logins) and administrators.
create or replace function public.hold_notice_can_act()
returns boolean
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select auth.uid() is not null
     and (public.is_role_admin()
          or exists (select 1
                       from public.user_profile up
                      where up.id = auth.uid()
                        and coalesce(up.is_active, false)
                        and up.id = any (public.hold_notice_assignee_ids())));
$$;

create or replace function public.hold_notice_payer_alias_id(p_hold_id uuid)
returns uuid
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select coalesce(h.payer_alias_id, bp.payer_alias_id)
    from public.resident_hold_event h
    left join public.billing_profile bp on bp.id = h.billing_profile_id
   where h.id = p_hold_id;
$$;

-- The resident's current home: Assignment -> Bed -> Room -> Facility.
create or replace function public.hold_notice_home(p_resident_id uuid)
returns table (facility_id uuid, home_name text, address text, llc_id text)
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select f.id,
         nullif(btrim(regexp_replace(f.name, '^#[0-9]+\s*', '')), ''),
         f.address,
         f.llc_id
    from public.assignment asg
    join public.bed b on b.id = asg.bed_id
    join public.room r on r.id = b.room_id
    join public.facility f on f.id = r.facility_id
   where asg.resident_id = p_resident_id
     and asg.status = 'active'
   order by asg.start_date desc
   limit 1;
$$;

create or replace function public.hold_notice_reason_label(p_reason text)
returns text
language sql
immutable
set search_path = pg_catalog, public
as $$
  select case p_reason
           when 'emergency_room'    then 'Sent To Emergency Room'
           when 'admitted_hospital' then 'Admitted to Hospital'
           when 'discharged_snf'    then 'Discharged to SNF'
           when 'awol_elopement'    then 'AWOL / Elopement'
           when 'signed_out_self'   then 'Signed Out (Self)'
           when 'other'             then 'Other'
           else coalesce(p_reason, 'Unknown')
         end;
$$;

-- A claim is "a send in progress" for 15 minutes. NULL, older, or more than a
-- minute in the future (a direct edit) counts as dead.
create or replace function public.hold_notice_claim_live(p_claimed_at timestamptz)
returns boolean
language sql
stable
set search_path = pg_catalog, public
as $$
  select p_claimed_at is not null
     and p_claimed_at >  now() - interval '15 minutes'
     and p_claimed_at <= now() + interval '1 minute';
$$;

-- Display name for notes: first + last, else email.
create or replace function public.hold_notice_person_name(p_user_id uuid)
returns text
language sql
stable
security definer
set search_path = pg_catalog, public
as $$
  select coalesce(
           (select coalesce(nullif(trim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''), up.email)
              from public.user_profile up
             where up.id = p_user_id),
           'an administrator');
$$;

-- 'ok', or 'refused: <why>'.
create or replace function public.hold_notice_check(p_hold_id uuid, p_kind text, p_now timestamptz default now())
returns text
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  h         public.resident_hold_event;
  a         public.payer_alias;
  v_go      timestamptz := public.hold_notice_go_live();
  v_reasons text[];
begin
  if p_kind is null or p_kind not in ('leave', 'return') then
    return 'refused: unknown notice kind';
  end if;

  select * into h from public.resident_hold_event where id = p_hold_id;
  if not found then
    return 'refused: hold not found';
  end if;
  if v_go is null then
    return 'refused: go-live time is not set';
  end if;
  if h.hold_start < v_go then
    return 'refused: hold started before go-live';
  end if;

  select * into a from public.payer_alias where id = public.hold_notice_payer_alias_id(h.id);
  if not found then
    return 'refused: no payer on this hold';
  end if;
  if a.canonical = 'mastercare_recuperative' then
    return 'refused: MasterCare Recuperative gets no automatic notice';
  end if;
  if a.canonical is distinct from 'mastercare_long_term' then
    return 'refused: payer is not MasterCare Long-Term';
  end if;

  if p_kind = 'leave' then
    if h.status is distinct from 'active' then
      return 'refused: hold is not active';
    end if;
    if h.notification_sent then
      return 'refused: MasterCare already notified';
    end if;
    if h.hold_start > p_now - interval '48 hours' then
      return 'refused: out less than 48 hours';
    end if;
    v_reasons := case when coalesce(cardinality(a.notify_for_hold_reasons), 0) > 0
                      then a.notify_for_hold_reasons
                      else array['emergency_room', 'admitted_hospital', 'discharged_snf'] end;
    if h.hold_reason is null or not (h.hold_reason = any (v_reasons)) then
      return 'refused: hold reason is not on the notice list';
    end if;
    if exists (select 1 from public.task t
                where t.task_type = 'mastercare_hold_notice'
                  and t.source_entity_id = h.id
                  and t.status = 'cancelled') then
      return 'refused: the notice was skipped';
    end if;
  else
    if h.status is distinct from 'returned' then
      return 'refused: hold is not returned';
    end if;
    if not h.notification_sent or h.notification_sent_at is null then
      return 'refused: no leave notice was recorded';
    end if;
    if h.return_notification_sent_at is not null then
      return 'refused: return notice already sent';
    end if;
    if h.return_notification_sent and public.hold_notice_claim_live(h.return_notification_claimed_at) then
      return 'refused: a return notice send is in progress';
    end if;
  end if;

  return 'ok';
end;
$$;

-- The one place the recipient comes from. refusal is NULL when email is good.
create or replace function public.hold_notice_recipient(p_hold_id uuid, out email text, out refusal text)
language plpgsql
stable
security definer
set search_path = pg_catalog, public
as $$
declare
  v_raw    text;
  v_domain text;
begin
  select a.hold_notification_email into v_raw
    from public.payer_alias a
   where a.id = public.hold_notice_payer_alias_id(p_hold_id);
  v_raw := lower(btrim(coalesce(v_raw, '')));
  select lower(btrim(coalesce(c.value, ''))) into v_domain
    from public.app_config c where c.key = 'hold_notice_allowed_domain';

  if v_raw = '' then
    refusal := 'refused: the payer has no hold notice address';
  elsif v_raw !~ '^[a-z0-9._%+-]+@[a-z0-9.-]+$' then
    refusal := 'refused: the hold notice address is not one plain email address';
  elsif split_part(v_raw, '@', 1) ~ '^billing([+.-].*)?$' then
    refusal := 'refused: billing@ addresses never receive resident updates';
  elsif coalesce(v_domain, '') = '' then
    refusal := 'refused: hold_notice_allowed_domain is not set';
  elsif split_part(v_raw, '@', 2) <> v_domain then
    refusal := 'refused: the hold notice address is not at ' || v_domain;
  else
    email := v_raw;
  end if;
end;
$$;

-- ── 4. the generator ────────────────────────────────────────────────────────
create or replace function public.generate_hold_notice_tasks(
  p_dry_run boolean default true,
  p_now     timestamptz default now()
)
returns table (action text, hold_id uuid, resident_name text, home_name text,
               assignee_email text, reviewer_email text, title text, due_date date)
language plpgsql
volatile
security definer
set search_path = pg_catalog, public
as $$
declare
  v_go        timestamptz := public.hold_notice_go_live();
  v_assignees uuid[]      := public.hold_notice_assignee_ids();
  v_esc       uuid;
  v_mgr       uuid;
  v_prev      text;
  h           record;
  u           record;
  v_check     text;
  v_alias     public.payer_alias;
  v_res       text;
  v_fac_id    uuid;
  v_home      text;
  v_addr      text;
  v_title     text;
  v_desc      text;
  v_ac        text;
  v_due       date;
  v_rev       uuid;
  v_rev_email text;
  v_task      uuid;
begin
  if v_go is null then
    return query select 'not configured: hold_notice_go_live_at'::text, null::uuid, null::text, null::text,
                        null::text, null::text, null::text, null::date;
    return;
  end if;
  if coalesce(cardinality(v_assignees), 0) = 0 then
    return query select 'not configured: hold_notice_assignees'::text, null::uuid, null::text, null::text,
                        null::text, null::text, null::text, null::date;
    return;
  end if;

  select nullif(btrim(c.value), '')::uuid into v_esc
    from public.app_config c where c.key = 'hold_notice_escalate_to';

  select up.id into v_mgr
    from public.user_profile up
    join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where fa.assigned_role = 'app_manager' and coalesce(up.is_active, false)
   order by up.created_at
   limit 1;

  v_prev := current_setting('app.hold_notice_rpc', true);
  perform set_config('app.hold_notice_rpc', 'on', true);

  for h in
    select e.*
      from public.resident_hold_event e
     where e.status = 'active'
       and e.notification_sent = false
       and e.hold_start >= v_go
       and e.hold_start <= p_now - interval '48 hours'
     order by e.hold_start, e.id
     -- A hold being changed right now (Mark notified, Mark returned) is
     -- skipped and picked up on the next run, never acted on mid-change.
     for no key update of e skip locked
  loop
    select nullif(trim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')), '')
      into v_res
      from public.resident r where r.id = h.resident_id;
    v_res := coalesce(v_res, 'Unknown resident');

    select hm.facility_id, hm.home_name, hm.address
      into v_fac_id, v_home, v_addr
      from public.hold_notice_home(h.resident_id) hm;
    if not found then
      v_fac_id := null; v_home := null; v_addr := null;
    end if;

    v_check := public.hold_notice_check(h.id, 'leave', p_now);
    if v_check <> 'ok' then
      return query select ('skipped: ' || v_check)::text, h.id, v_res, v_home,
                          null::text, null::text, null::text, null::date;
      continue;
    end if;
    if exists (select 1 from public.task t
                where t.task_type = 'mastercare_hold_notice'
                  and t.source_entity_id = h.id
                  and t.status in ('approved', 'cancelled')) then
      return query select 'skipped: notice already closed'::text, h.id, v_res, v_home,
                          null::text, null::text, null::text, null::date;
      continue;
    end if;

    select * into v_alias from public.payer_alias where id = public.hold_notice_payer_alias_id(h.id);

    v_title := 'Resident out of the home more than 48 hours — ' || v_res || ', '
               || coalesce(v_home, 'Unknown home') || ' — decision needed';
    v_due   := ((h.hold_start + interval '72 hours') at time zone 'America/Los_Angeles')::date;
    v_desc  := v_res || ' has been out of ' || coalesce(v_home, 'the home')
               || ' for 48 hours or more. MasterCare needs to be told.' || E'\n\n'
               || 'Resident: ' || v_res || E'\n'
               || 'Home: ' || coalesce(v_home, 'N/A') || E'\n'
               || 'Address: ' || coalesce(nullif(btrim(v_addr), ''), 'N/A') || E'\n'
               || 'Date of absence: '
               || to_char(h.hold_start at time zone 'America/Los_Angeles', 'FMMonth FMDD, YYYY') || E'\n'
               || 'Reason: ' || public.hold_notice_reason_label(h.hold_reason) || E'\n'
               || 'Payer: ' || coalesce(v_alias.alias, 'MasterCare Long-Term') || E'\n\n'
               || 'What to do:' || E'\n'
               || '1. Click "Send MasterCare notice", check the preview, then click Send.' || E'\n'
               || '2. If MasterCare was already told another way, click "Mark MasterCare notified".' || E'\n'
               || '3. If no notice should go out, click Skip and write the reason.' || E'\n'
               || 'One person''s action closes this task for everyone.';
    v_ac    := 'Closed by Send, by Mark MasterCare notified, or by Skip with a reason. '
               || 'Mark done is not used for this task.';

    for u in
      select up.id, lower(up.email) as email, coalesce(up.is_active, false) as active
        from public.user_profile up
       where up.id = any (v_assignees)
       order by up.id
    loop
      v_rev := case when u.id = v_esc then v_mgr else coalesce(v_esc, v_mgr) end;
      select lower(up.email) into v_rev_email from public.user_profile up where up.id = v_rev;

      if not u.active then
        return query select 'skipped: assignee inactive'::text, h.id, v_res, v_home, u.email, v_rev_email, v_title, v_due;
        continue;
      end if;

      if exists (select 1 from public.task t
                  where t.task_type = 'mastercare_hold_notice'
                    and t.source_entity_id = h.id
                    and t.assigned_to = u.id) then
        return query select 'skipped: already created'::text, h.id, v_res, v_home, u.email, v_rev_email, v_title, v_due;
        continue;
      end if;

      if p_dry_run then
        return query select 'would create'::text, h.id, v_res, v_home, u.email, v_rev_email, v_title, v_due;
        continue;
      end if;

      v_task := null;
      insert into public.task (title, description, acceptance_criteria, due_date, priority, source, task_type,
                               assigned_to, assigned_by, reviewer_id, status, source_entity_type, source_entity_id,
                               resident_id, facility_id, last_activity_at)
      values (v_title, v_desc, v_ac, v_due, 'high', 'auto', 'mastercare_hold_notice',
              u.id, v_mgr, v_rev, 'pending', 'resident_hold_event', h.id,
              h.resident_id, v_fac_id, now())
      on conflict do nothing
      returning id into v_task;

      if v_task is null then
        return query select 'skipped: already created'::text, h.id, v_res, v_home, u.email, v_rev_email, v_title, v_due;
        continue;
      end if;

      insert into public.system_alert (alert_type, alert_domain, severity, assigned_to_user_id, resident_id, facility_id,
                                       title, description, action_url, context_key, source_entity_type,
                                       source_entity_id, triggered_at, triggered_by_action, task_id, promotable)
      values ('mastercare_hold_notice_due', 'task', 'warning', u.id::text, h.resident_id, v_fac_id,
              v_title, v_res || ' has been out of the home for 48 hours or more. MasterCare needs a decision.',
              '/tasks?task=' || v_task, 'hold_notice_' || h.id::text || '_' || u.id::text, 'task',
              v_task::text, now(), 'hold_notice_schedule', v_task, false);

      return query select 'created'::text, h.id, v_res, v_home, u.email, v_rev_email, v_title, v_due;
    end loop;
  end loop;

  perform set_config('app.hold_notice_rpc', coalesce(v_prev, ''), true);
end;
$$;

-- ── 5. guard ────────────────────────────────────────────────────────────────
create or replace function public.task_hold_notice_guard()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_rpc boolean := coalesce(current_setting('app.hold_notice_rpc', true), '') = 'on';
  v_ok  boolean;
begin
  if tg_op = 'DELETE' then
    if not v_rpc then
      raise exception 'A MasterCare hold notice task cannot be deleted.' using errcode = '42501';
    end if;
    return old;
  end if;

  if tg_op = 'INSERT' then
    if not v_rpc then
      raise exception 'MasterCare hold notice tasks are created only by generate_hold_notice_tasks().'
        using errcode = '42501';
    end if;
    if new.status is distinct from 'pending' then
      raise exception 'A new MasterCare hold notice task must start as pending.' using errcode = 'check_violation';
    end if;
    return new;
  end if;

  -- UPDATE
  if new.task_type is distinct from old.task_type then
    raise exception 'The type of a MasterCare hold notice task cannot change.' using errcode = 'check_violation';
  end if;
  if new.source_entity_id is distinct from old.source_entity_id
     or new.source_entity_type is distinct from old.source_entity_type
     or new.assigned_to is distinct from old.assigned_to then
    raise exception 'The hold and assignee of a MasterCare hold notice task cannot change.'
      using errcode = 'check_violation';
  end if;
  if not v_rpc
     and (new.reviewer_id is distinct from old.reviewer_id
          or new.assigned_by is distinct from old.assigned_by
          or new.due_date is distinct from old.due_date
          or new.resident_id is distinct from old.resident_id
          or new.facility_id is distinct from old.facility_id
          or new.priority is distinct from old.priority
          or new.source is distinct from old.source
          or new.title is distinct from old.title
          or new.description is distinct from old.description
          or new.acceptance_criteria is distinct from old.acceptance_criteria) then
    raise exception 'The details of a MasterCare hold notice task cannot be edited.' using errcode = 'check_violation';
  end if;

  if new.status is distinct from old.status then
    if old.status in ('approved', 'cancelled') then
      raise exception 'A closed MasterCare hold notice task cannot be reopened.' using errcode = 'check_violation';
    end if;
    if new.status = 'approved' then
      select h.notification_sent and h.notification_sent_at is not null
        into v_ok
        from public.resident_hold_event h
       where h.id = new.source_entity_id;
      if not v_rpc or not coalesce(v_ok, false) then
        raise exception 'This task closes only by Send or Mark MasterCare notified (or Skip).'
          using errcode = 'check_violation';
      end if;
    elsif new.status = 'cancelled' then
      if not v_rpc then
        raise exception 'Use Skip (with a reason) to close this task without a notice.' using errcode = 'check_violation';
      end if;
    else
      raise exception 'This task closes only by Send, Mark MasterCare notified, or Skip.' using errcode = 'check_violation';
    end if;
  end if;

  return new;
end;
$$;

create or replace trigger trg_task_hold_notice_guard_ins
  before insert on public.task
  for each row when (new.task_type = 'mastercare_hold_notice')
  execute function public.task_hold_notice_guard();

create or replace trigger trg_task_hold_notice_guard_upd
  before update on public.task
  for each row when (old.task_type = 'mastercare_hold_notice' or new.task_type = 'mastercare_hold_notice')
  execute function public.task_hold_notice_guard();

create or replace trigger trg_task_hold_notice_guard_del
  before delete on public.task
  for each row when (old.task_type = 'mastercare_hold_notice')
  execute function public.task_hold_notice_guard();

-- ── 6. one copy closed closes them all ──────────────────────────────────────
create or replace function public.task_close_hold_notice_siblings()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_closer_id uuid;
  v_note      text;
  v_now       timestamptz := now();
  v_prev      text;
  v_sib       record;
begin
  if new.task_type is distinct from 'mastercare_hold_notice'
     or new.source_entity_id is null
     or new.status not in ('approved', 'cancelled') then
    return null;
  end if;
  -- The copies closed below fire this trigger again; the outer run already
  -- handles every copy, so the nested run does nothing.
  if coalesce(current_setting('app.hold_notice_sibling', true), '') = 'on' then
    return null;
  end if;

  -- app.hold_notice_actor: a user id (set by record_sent), 'none' (a system
  -- change, e.g. the hold-ended trigger with no login), or empty.
  if coalesce(current_setting('app.hold_notice_actor', true), '') = 'none' then
    v_closer_id := null;
  else
    v_closer_id := coalesce(
      (select up.id from public.user_profile up
        where up.id = nullif(current_setting('app.hold_notice_actor', true), '')::uuid),
      (select up.id from public.user_profile up where up.id = auth.uid()),
      new.assigned_to);
  end if;
  v_note := coalesce(nullif(btrim(new.review_note), ''),
                     'Closed automatically - '
                     || case when new.status = 'approved' then 'MasterCare notice recorded' else 'cancelled' end
                     || ' by ' || public.hold_notice_person_name(v_closer_id));

  v_prev := current_setting('app.hold_notice_rpc', true);
  perform set_config('app.hold_notice_rpc', 'on', true);
  perform set_config('app.hold_notice_sibling', 'on', true);

  for v_sib in
    select t.id, t.status
      from public.task t
     where t.task_type = 'mastercare_hold_notice'
       and t.source_entity_id = new.source_entity_id
       and t.id <> new.id
       and t.status in ('pending', 'rework', 'submitted')
     order by t.id
     for update
  loop
    if new.status = 'approved' then
      update public.task t
         set status           = 'approved',
             reviewed_at      = coalesce(t.reviewed_at, v_now),
             closed_at        = coalesce(t.closed_at, v_now),
             last_activity_at = v_now,
             review_note      = v_note
       where t.id = v_sib.id
         and t.task_type = 'mastercare_hold_notice'
         and t.status in ('pending', 'rework', 'submitted');
    else
      update public.task t
         set status           = 'cancelled',
             closed_at        = coalesce(t.closed_at, v_now),
             last_activity_at = v_now,
             review_note      = v_note
       where t.id = v_sib.id
         and t.task_type = 'mastercare_hold_notice'
         and t.status in ('pending', 'rework', 'submitted');
    end if;

    if found then
      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (v_sib.id, new.status, v_sib.status, new.status, v_closer_id, v_note);

      update public.system_alert a
         set resolved_at = v_now,
             resolved_by = 'mastercare_hold_notice_sibling_close'
       where a.resolved_at is null
         and ((a.source_entity_type = 'task' and a.source_entity_id = v_sib.id::text)
              or a.task_id = v_sib.id);
    end if;
  end loop;

  -- The copy that was closed: resolve its own alerts too.
  update public.system_alert a
     set resolved_at = v_now,
         resolved_by = 'mastercare_hold_notice_closed'
   where a.resolved_at is null
     and ((a.source_entity_type = 'task' and a.source_entity_id = new.id::text)
          or a.task_id = new.id);

  perform set_config('app.hold_notice_sibling', '', true);
  perform set_config('app.hold_notice_rpc', coalesce(v_prev, ''), true);
  return null;
end;
$$;

create or replace trigger trg_task_close_hold_notice_siblings
  after update of status on public.task
  for each row
  when (new.task_type = 'mastercare_hold_notice'
        and new.status in ('approved', 'cancelled')
        and old.status is distinct from new.status)
  execute function public.task_close_hold_notice_siblings();

-- ── 7. hold ends or is deleted: cancel its open notice tasks ───────────────
create or replace function public.hold_notice_on_hold_end()
returns trigger
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_hold_id   uuid;
  v_resident  uuid;
  v_what      text;
  v_claimed   boolean;
  v_note      text;
  v_now       timestamptz := now();
  v_actor     uuid;
  v_prev      text;
  v_prev_actor text;
  v_first     uuid;
  v_n         integer := 0;
  v_llc       text;
  v_sib       record;
begin
  if tg_op = 'DELETE' then
    v_hold_id := old.id; v_resident := old.resident_id; v_what := 'deleted';
    v_claimed := old.notification_sent;
  else
    if old.status is distinct from 'active' or new.status = 'active' then
      return null;
    end if;
    -- A send has claimed (or confirmed) the notice: leave the copies for it.
    if new.notification_sent then
      return null;
    end if;
    v_hold_id := new.id; v_resident := new.resident_id; v_what := new.status;
    v_claimed := false;
  end if;

  begin
    v_actor := (select up.id from public.user_profile up where up.id = auth.uid());
    v_note := 'Closed automatically - hold ' ||
              case when v_what = 'deleted' then 'deleted' else 'ended (' || v_what || ')' end ||
              ' before a MasterCare notice was sent';

    v_prev := current_setting('app.hold_notice_rpc', true);
    v_prev_actor := current_setting('app.hold_notice_actor', true);
    perform set_config('app.hold_notice_rpc', 'on', true);
    perform set_config('app.hold_notice_actor', coalesce(v_actor::text, 'none'), true);

    for v_sib in
      select t.id, t.status
        from public.task t
       where t.task_type = 'mastercare_hold_notice'
         and t.source_entity_id = v_hold_id
         and t.status in ('pending', 'rework', 'submitted')
       order by t.id
       for update
    loop
      update public.task t
         set status           = 'cancelled',
             closed_at        = coalesce(t.closed_at, v_now),
             last_activity_at = v_now,
             review_note      = v_note
       where t.id = v_sib.id
         and t.status in ('pending', 'rework', 'submitted');

      if found then
        v_n := v_n + 1;
        v_first := coalesce(v_first, v_sib.id);
        insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
        values (v_sib.id, 'cancelled', v_sib.status, 'cancelled', v_actor, v_note);
        update public.system_alert a
           set resolved_at = v_now,
               resolved_by = 'mastercare_hold_notice_hold_ended'
         where a.resolved_at is null
           and ((a.source_entity_type = 'task' and a.source_entity_id = v_sib.id::text)
                or a.task_id = v_sib.id);
      end if;
    end loop;

    -- The resident check skips the note when the hold is being removed
    -- because the resident itself is being deleted.
    if v_n > 0 and not v_claimed and exists (select 1 from public.resident r where r.id = v_resident) then
      select hm.llc_id into v_llc from public.hold_notice_home(v_resident) hm;
      insert into public.resident_note (resident_id, llc_id, note_type, body, author_user_id, source_task_id)
      values (v_resident, v_llc, 'administrative', 'Hold ended before MasterCare notice was sent.', v_actor, v_first);
    end if;

    perform set_config('app.hold_notice_actor', coalesce(v_prev_actor, ''), true);
    perform set_config('app.hold_notice_rpc', coalesce(v_prev, ''), true);
  exception when others then
    -- Never block the hold change (billing). Leave a visible alert instead.
    raise warning 'hold_notice_on_hold_end failed for hold %: %', v_hold_id, sqlerrm;
    begin
      insert into public.system_alert (alert_type, alert_domain, severity, assigned_role, notify_roles,
                                       resident_id, title, description, context_key, source_entity_type,
                                       source_entity_id, triggered_at, triggered_by_action, promotable)
      values ('hold_notice_cancel_failed', 'task', 'critical', 'executive_director', array['executive_director'],
              case when exists (select 1 from public.resident r where r.id = v_resident) then v_resident end,
              'MasterCare notice tasks were not closed',
              'A hold ended but its MasterCare notice tasks could not be closed automatically: ' || sqlerrm,
              'hold_notice_cancel_failed_' || v_hold_id::text, 'resident_hold_event', v_hold_id::text,
              now(), 'hold_notice_on_hold_end', false);
    exception when others then
      null;
    end;
  end;

  return null;
end;
$$;

create or replace trigger trg_hold_notice_on_hold_end
  after update of status on public.resident_hold_event
  for each row
  when (old.status = 'active' and new.status is distinct from 'active')
  execute function public.hold_notice_on_hold_end();

create or replace trigger trg_hold_notice_on_hold_delete
  after delete on public.resident_hold_event
  for each row
  execute function public.hold_notice_on_hold_end();

-- ── 8. Skip and Mark MasterCare notified (people) ───────────────────────────
create or replace function public.hold_notice_skip(p_task_id uuid, p_reason text)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_uid    uuid := auth.uid();
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  t        public.task;
  h        public.resident_hold_event;
  v_name   text;
  v_note   text;
  v_open   integer;
  v_prev   text;
  v_llc    text;
  v_first  record;
  v_takeover text := '';
begin
  if v_uid is null or not public.hold_notice_can_act() then
    raise exception 'Only the MasterCare notice team or an administrator can skip a notice.' using errcode = '42501';
  end if;
  if v_reason is null then
    raise exception 'A reason is required to skip a MasterCare notice.' using errcode = '22023';
  end if;
  if length(v_reason) > 1000 then
    raise exception 'The reason is too long (1000 characters at most).' using errcode = '22023';
  end if;

  select * into t from public.task where id = p_task_id;
  if not found or t.task_type is distinct from 'mastercare_hold_notice' then
    raise exception 'That is not a MasterCare hold notice task.' using errcode = 'P0002';
  end if;

  -- Lock order everywhere: the hold first, then its copies by id.
  select * into h from public.resident_hold_event where id = t.source_entity_id for update;
  if found and h.notification_sent then
    if h.notification_sent_at is not null then
      raise exception 'MasterCare is already notified for this hold.' using errcode = '55000';
    end if;
    if public.hold_notice_claim_live(h.notification_claimed_at) then
      raise exception 'A send is in progress for this hold. Try again in a few minutes.' using errcode = '55000';
    end if;
    -- A claim that never confirmed: take it over. The email may still have
    -- gone out, so the note says so.
    update public.resident_hold_event e
       set notification_sent = false, notification_claimed_at = null
     where e.id = h.id and e.notification_sent = true and e.notification_sent_at is null;
    v_takeover := ' A send started '
      || coalesce(to_char(h.notification_claimed_at at time zone 'America/Los_Angeles', 'Mon FMDD, FMHH12:MI AM') || ' PT', 'earlier')
      || ' was never confirmed and may have reached MasterCare.';
  end if;

  perform 1 from public.task x
   where x.task_type = 'mastercare_hold_notice' and x.source_entity_id = t.source_entity_id
   order by x.id
   for update;

  select count(*) into v_open from public.task x
   where x.task_type = 'mastercare_hold_notice' and x.source_entity_id = t.source_entity_id
     and x.status in ('pending', 'rework', 'submitted');
  if v_open = 0 then
    raise exception 'This MasterCare notice is already closed.' using errcode = '55000';
  end if;

  v_name := public.hold_notice_person_name(v_uid);
  v_note := 'Skipped by ' || v_name || case when v_takeover = '' then ' - no MasterCare notice sent.' else ' -' || v_takeover end
            || ' Reason: ' || v_reason;

  v_prev := current_setting('app.hold_notice_rpc', true);
  perform set_config('app.hold_notice_rpc', 'on', true);

  -- Close one open copy; the sibling trigger closes the rest with the same
  -- note, one task_event each, alerts resolved.
  select x.id, x.status into v_first
    from public.task x
   where x.task_type = 'mastercare_hold_notice' and x.source_entity_id = t.source_entity_id
     and x.status in ('pending', 'rework', 'submitted')
   order by (x.id = p_task_id) desc, x.id
   limit 1;

  update public.task x
     set status = 'cancelled', closed_at = coalesce(x.closed_at, now()),
         last_activity_at = now(), review_note = v_note
   where x.id = v_first.id;

  insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
  values (v_first.id, 'cancelled', v_first.status, 'cancelled', v_uid, v_note);

  perform set_config('app.hold_notice_rpc', coalesce(v_prev, ''), true);

  if t.resident_id is not null and exists (select 1 from public.resident r where r.id = t.resident_id) then
    select hm.llc_id into v_llc from public.hold_notice_home(t.resident_id) hm;
    insert into public.resident_note (resident_id, llc_id, note_type, body, author_user_id, source_task_id)
    values (t.resident_id, v_llc, 'administrative',
            'MasterCare hold notice skipped by ' || v_name || '.'
            || case when v_takeover = '' then ' No notice was sent.' else v_takeover end
            || ' Reason: ' || v_reason,
            v_uid, p_task_id);
  end if;

  return v_open;
end;
$$;

create or replace function public.hold_notice_mark_by_hand(p_hold_id uuid)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_uid    uuid := auth.uid();
  h        public.resident_hold_event;
  a        public.payer_alias;
  v_go     timestamptz := public.hold_notice_go_live();
  v_name   text;
  v_note   text;
  v_open   integer;
  v_prev   text;
  v_llc    text;
  v_first  record;
  v_first_id uuid;
begin
  if v_uid is null or not public.hold_notice_can_act() then
    raise exception 'Only the MasterCare notice team or an administrator can mark MasterCare notified.'
      using errcode = '42501';
  end if;

  select * into h from public.resident_hold_event where id = p_hold_id for update;
  if not found then
    raise exception 'Hold not found.' using errcode = 'P0002';
  end if;
  if v_go is null or h.hold_start < v_go then
    raise exception 'This hold started before go-live; it is not handled here.' using errcode = '55000';
  end if;
  select * into a from public.payer_alias where id = public.hold_notice_payer_alias_id(h.id);
  if not found or a.canonical is distinct from 'mastercare_long_term' then
    raise exception 'Only MasterCare Long-Term holds are handled here.' using errcode = '55000';
  end if;
  if h.status is distinct from 'active' then
    raise exception 'This hold is no longer active.' using errcode = '55000';
  end if;
  if h.notification_sent and h.notification_sent_at is null
     and public.hold_notice_claim_live(h.notification_claimed_at) then
    raise exception 'A send is in progress for this hold. Try again in a few minutes.' using errcode = '55000';
  end if;

  -- Also recovers a send that claimed the hold but never confirmed.
  update public.resident_hold_event e
     set notification_sent    = true,
         notification_sent_at = now(),
         notification_method  = 'by_hand'
   where e.id = p_hold_id
     and (e.notification_sent = false or e.notification_sent_at is null)
     and e.status = 'active';
  if not found then
    raise exception 'MasterCare is already marked notified for this hold.' using errcode = '55000';
  end if;

  v_name := public.hold_notice_person_name(v_uid);
  v_note := 'MasterCare notified by hand - marked by ' || v_name;

  perform 1 from public.task x
   where x.task_type = 'mastercare_hold_notice' and x.source_entity_id = p_hold_id
   order by x.id
   for update;

  select count(*) into v_open from public.task x
   where x.task_type = 'mastercare_hold_notice' and x.source_entity_id = p_hold_id
     and x.status in ('pending', 'rework', 'submitted');

  if v_open > 0 then
    v_prev := current_setting('app.hold_notice_rpc', true);
    perform set_config('app.hold_notice_rpc', 'on', true);

    select x.id, x.status into v_first
      from public.task x
     where x.task_type = 'mastercare_hold_notice' and x.source_entity_id = p_hold_id
       and x.status in ('pending', 'rework', 'submitted')
     order by (x.assigned_to = v_uid) desc, x.id
     limit 1;

    update public.task x
       set status = 'approved', reviewed_at = coalesce(x.reviewed_at, now()),
           closed_at = coalesce(x.closed_at, now()), last_activity_at = now(), review_note = v_note
     where x.id = v_first.id;

    insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
    values (v_first.id, 'approved', v_first.status, 'approved', v_uid, v_note);
    v_first_id := v_first.id;

    perform set_config('app.hold_notice_rpc', coalesce(v_prev, ''), true);
  end if;

  if exists (select 1 from public.resident r where r.id = h.resident_id) then
    select hm.llc_id into v_llc from public.hold_notice_home(h.resident_id) hm;
    insert into public.resident_note (resident_id, llc_id, note_type, body, author_user_id, source_task_id)
    values (h.resident_id, v_llc, 'administrative',
            'MasterCare marked notified by hand by ' || v_name || '.', v_uid, v_first_id);
  end if;

  return v_open;
end;
$$;

-- ── 9. for the send function only (service_role) ────────────────────────────
-- Claim: the conditional stamp that lets exactly one Send through.
create or replace function public.hold_notice_claim(p_hold_id uuid, p_kind text)
returns text
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  v_check text;
  v_rcpt  record;
begin
  perform 1 from public.resident_hold_event where id = p_hold_id for update;

  v_check := public.hold_notice_check(p_hold_id, p_kind);
  if v_check <> 'ok' then
    return v_check;
  end if;
  select * into v_rcpt from public.hold_notice_recipient(p_hold_id);
  if v_rcpt.refusal is not null then
    return v_rcpt.refusal;
  end if;

  if p_kind = 'leave' then
    if not exists (select 1 from public.task t
                    where t.task_type = 'mastercare_hold_notice'
                      and t.source_entity_id = p_hold_id
                      and t.status in ('pending', 'rework', 'submitted')) then
      return 'refused: no open notice task for this hold';
    end if;
    update public.resident_hold_event e
       set notification_sent = true, notification_claimed_at = now()
     where e.id = p_hold_id and e.notification_sent = false and e.notification_sent_at is null;
  else
    -- A dead return claim (older than 15 minutes, never confirmed) may be
    -- claimed again; a confirmed return notice never.
    update public.resident_hold_event e
       set return_notification_sent = true, return_notification_claimed_at = now()
     where e.id = p_hold_id
       and e.return_notification_sent_at is null
       and (e.return_notification_sent = false
            or not public.hold_notice_claim_live(e.return_notification_claimed_at));
  end if;
  if not found then
    return 'refused: already claimed';
  end if;
  return 'ok';
end;
$$;

-- Release: undo a claim that was never confirmed (the send failed).
create or replace function public.hold_notice_release(p_hold_id uuid, p_kind text)
returns boolean
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  h       public.resident_hold_event;
  v_prev  text;
  v_prev_actor text;
  v_first uuid;
  v_n     integer := 0;
  v_llc   text;
  v_note  text;
  v_sib   record;
begin
  if p_kind = 'leave' then
    update public.resident_hold_event e
       set notification_sent = false, notification_claimed_at = null
     where e.id = p_hold_id and e.notification_sent = true and e.notification_sent_at is null
    returning * into h;
    if not found then
      return false;
    end if;
    -- The hold ended while the send was pending: do what the hold-ended
    -- trigger would have done.
    if h.status is distinct from 'active' then
      v_note := 'Closed automatically - hold ended (' || h.status || ') before a MasterCare notice was sent';
      v_prev := current_setting('app.hold_notice_rpc', true);
      v_prev_actor := current_setting('app.hold_notice_actor', true);
      perform set_config('app.hold_notice_rpc', 'on', true);
      perform set_config('app.hold_notice_actor', 'none', true);
      for v_sib in
        select t.id, t.status from public.task t
         where t.task_type = 'mastercare_hold_notice' and t.source_entity_id = p_hold_id
           and t.status in ('pending', 'rework', 'submitted')
         order by t.id
         for update
      loop
        update public.task t
           set status = 'cancelled', closed_at = coalesce(t.closed_at, now()),
               last_activity_at = now(), review_note = v_note
         where t.id = v_sib.id and t.status in ('pending', 'rework', 'submitted');
        if found then
          v_n := v_n + 1;
          v_first := coalesce(v_first, v_sib.id);
          insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
          values (v_sib.id, 'cancelled', v_sib.status, 'cancelled', null, v_note);
        end if;
      end loop;
      perform set_config('app.hold_notice_actor', coalesce(v_prev_actor, ''), true);
      perform set_config('app.hold_notice_rpc', coalesce(v_prev, ''), true);
      if v_n > 0 and exists (select 1 from public.resident r where r.id = h.resident_id) then
        select hm.llc_id into v_llc from public.hold_notice_home(h.resident_id) hm;
        insert into public.resident_note (resident_id, llc_id, note_type, body, author_user_id, source_task_id)
        values (h.resident_id, v_llc, 'administrative', 'Hold ended before MasterCare notice was sent.', null, v_first);
      end if;
    end if;
    return true;
  elsif p_kind = 'return' then
    update public.resident_hold_event e
       set return_notification_sent = false, return_notification_claimed_at = null
     where e.id = p_hold_id and e.return_notification_sent = true and e.return_notification_sent_at is null;
    return found;
  else
    return false;
  end if;
end;
$$;

-- Record: confirm a sent email, close the copies, write who/To/From.
create or replace function public.hold_notice_record_sent(p_hold_id uuid, p_kind text, p_actor uuid,
                                                          p_to text, p_from text)
returns integer
language plpgsql
security definer
set search_path = pg_catalog, public
as $$
declare
  h        public.resident_hold_event;
  v_actor  uuid := (select up.id from public.user_profile up where up.id = p_actor);
  v_name   text;
  v_note   text;
  v_open   integer := 0;
  v_prev   text;
  v_llc    text;
  v_first  record;
  v_first_id uuid;
  v_prev_actor text;
begin
  select * into h from public.resident_hold_event where id = p_hold_id for update;
  if not found then
    raise exception 'Hold not found.' using errcode = 'P0002';
  end if;
  v_name := public.hold_notice_person_name(v_actor);

  if p_kind = 'leave' then
    update public.resident_hold_event e
       set notification_sent_at = now(),
           notification_method  = 'crm'
     where e.id = p_hold_id and e.notification_sent = true and e.notification_sent_at is null;
    if not found then
      if h.notification_sent_at is not null and h.notification_method = 'crm' then
        return 0;  -- already recorded (a repeated call)
      end if;
      raise exception 'There is no unconfirmed leave notice claim on this hold.' using errcode = '55000';
    end if;

    v_note := 'Sent to MasterCare by ' || v_name || ' - To: ' || coalesce(p_to, '?') || ' - From: ' || coalesce(p_from, '?');

    perform 1 from public.task x
     where x.task_type = 'mastercare_hold_notice' and x.source_entity_id = p_hold_id
     order by x.id
     for update;
    select count(*) into v_open from public.task x
     where x.task_type = 'mastercare_hold_notice' and x.source_entity_id = p_hold_id
       and x.status in ('pending', 'rework', 'submitted');

    if v_open > 0 then
      v_prev := current_setting('app.hold_notice_rpc', true);
      v_prev_actor := current_setting('app.hold_notice_actor', true);
      perform set_config('app.hold_notice_rpc', 'on', true);
      perform set_config('app.hold_notice_actor', coalesce(v_actor::text, 'none'), true);

      select x.id, x.status into v_first
        from public.task x
       where x.task_type = 'mastercare_hold_notice' and x.source_entity_id = p_hold_id
         and x.status in ('pending', 'rework', 'submitted')
       order by (x.assigned_to = v_actor) desc, x.id
       limit 1;

      update public.task x
         set status = 'approved', reviewed_at = coalesce(x.reviewed_at, now()),
             closed_at = coalesce(x.closed_at, now()), last_activity_at = now(), review_note = v_note
       where x.id = v_first.id;

      insert into public.task_event (task_id, event, from_status, to_status, actor_id, detail)
      values (v_first.id, 'approved', v_first.status, 'approved', v_actor, v_note);
      v_first_id := v_first.id;

      perform set_config('app.hold_notice_actor', coalesce(v_prev_actor, ''), true);
      perform set_config('app.hold_notice_rpc', coalesce(v_prev, ''), true);
    end if;

    v_note := 'MasterCare notice (out 48 hours or more) sent by ' || v_name
              || '. To: ' || coalesce(p_to, '?') || '. From: ' || coalesce(p_from, '?') || '.';
  elsif p_kind = 'return' then
    update public.resident_hold_event e
       set return_notification_sent_at = now()
     where e.id = p_hold_id and e.return_notification_sent = true and e.return_notification_sent_at is null;
    if not found then
      if h.return_notification_sent_at is not null then
        return 0;  -- already recorded (a repeated call)
      end if;
      raise exception 'There is no unconfirmed return notice claim on this hold.' using errcode = '55000';
    end if;
    v_note := 'MasterCare return notice sent by ' || v_name
              || '. To: ' || coalesce(p_to, '?') || '. From: ' || coalesce(p_from, '?') || '.';
  else
    raise exception 'Unknown notice kind.' using errcode = '22023';
  end if;

  if exists (select 1 from public.resident r where r.id = h.resident_id) then
    select hm.llc_id into v_llc from public.hold_notice_home(h.resident_id) hm;
    insert into public.resident_note (resident_id, llc_id, note_type, body, author_user_id, source_task_id)
    values (h.resident_id, v_llc, 'administrative', v_note, v_actor, v_first_id);
  end if;

  return v_open;
end;
$$;

-- ── 10. resolve_alert_tasks: leave notice tasks alone ───────────────────────
-- Live text (20260904072503_alert_to_task_bridge) + the task_type filter.
create or replace function public.resolve_alert_tasks()
 returns integer
 language plpgsql
 security definer
 set search_path to 'public'
as $function$
declare
  v_closed integer := 0;
begin
  update public.task t
     set status           = 'cancelled',
         closed_at        = now(),
         review_note      = coalesce(
                              nullif(trim(a.resolved_notes), ''),
                              'Closed automatically: the system alert that raised this task was resolved.'),
         last_activity_at = now(),
         updated_at       = now()
    from public.system_alert a
   where a.task_id = t.id
     and a.resolved_at is not null
     and t.status not in ('approved', 'cancelled')
     and t.task_type is distinct from 'mastercare_hold_notice';

  get diagnostics v_closed = row_count;
  return v_closed;
end;
$function$;

-- ── grants ──────────────────────────────────────────────────────────────────
revoke all on function public.hold_notice_go_live()                                    from public, anon, authenticated;
revoke all on function public.hold_notice_assignee_ids()                               from public, anon, authenticated;
revoke all on function public.hold_notice_payer_alias_id(uuid)                         from public, anon, authenticated;
revoke all on function public.hold_notice_home(uuid)                                   from public, anon, authenticated;
revoke all on function public.hold_notice_person_name(uuid)                            from public, anon, authenticated;
revoke all on function public.hold_notice_claim_live(timestamptz)                      from public, anon, authenticated;
revoke all on function public.hold_notice_check(uuid, text, timestamptz)               from public, anon, authenticated;
revoke all on function public.hold_notice_recipient(uuid)                              from public, anon, authenticated;
revoke all on function public.generate_hold_notice_tasks(boolean, timestamptz)         from public, anon, authenticated;
revoke all on function public.task_hold_notice_guard()                                 from public, anon, authenticated;
revoke all on function public.task_close_hold_notice_siblings()                        from public, anon, authenticated;
revoke all on function public.hold_notice_on_hold_end()                                from public, anon, authenticated;
revoke all on function public.hold_notice_claim(uuid, text)                            from public, anon, authenticated;
revoke all on function public.hold_notice_release(uuid, text)                          from public, anon, authenticated;
revoke all on function public.hold_notice_record_sent(uuid, text, uuid, text, text)    from public, anon, authenticated;
revoke all on function public.hold_notice_can_act()                                    from public, anon;
revoke all on function public.hold_notice_skip(uuid, text)                             from public, anon;
revoke all on function public.hold_notice_mark_by_hand(uuid)                           from public, anon;

grant execute on function public.hold_notice_check(uuid, text, timestamptz)             to service_role;
grant execute on function public.hold_notice_recipient(uuid)                            to service_role;
grant execute on function public.hold_notice_claim(uuid, text)                          to service_role;
grant execute on function public.hold_notice_release(uuid, text)                        to service_role;
grant execute on function public.hold_notice_record_sent(uuid, text, uuid, text, text)  to service_role;
grant execute on function public.hold_notice_can_act()                                  to authenticated, service_role;
grant execute on function public.hold_notice_skip(uuid, text)                           to authenticated;
grant execute on function public.hold_notice_mark_by_hand(uuid)                         to authenticated;
