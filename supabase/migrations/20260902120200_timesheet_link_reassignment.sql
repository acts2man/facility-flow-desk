-- ============================================================================
-- Reassignment handling — a timesheet_link must never outlive the shift it names
-- ============================================================================
-- THE DEFECT
-- timesheet_link carries its OWN staff_id and facility_id, snapshotted when the
-- link was minted. Nothing has ever updated or retired those rows when
-- schedule_assignment.staff_id or facility_id later changed. And decideIssue (in
-- supabase/functions/_shared/timesheetLinkGuards.ts) asks only "does this SHIFT
-- hold a live link?" — it does not look at staff_id — so the shift is skipped
-- for ever and the person now on the board never gets one.
--
-- Measured on production 2026-09-01: since 2026-07-01, 28 shifts carry a live link
-- belonging to someone other than the caregiver on the board, and in 24 of them the
-- caregiver on the board never got a link at all.
--
-- THE WORKED CASE. schedule_assignment c4aed31c-0b2f-4856-85a1-707eae7c4a73,
-- 2026-08-31, Legacy Lane Senior Living II. Created for Deaja Colline Malcolm,
-- swapped to Shanice Downer, link emailed to Shanice on 08/30, swapped back to
-- Deaja on 08/31 at 10:58. Deaja got nothing. Shanice submitted on 09/01 using her
-- stale link and a lead approved it — an approved time report on the wrong home and
-- the wrong LLC.
--
-- WHAT THIS TRIGGER DOES, AND WHAT IT REFUSES TO DO
--   • 'issued' link that no longer matches the assignment -> status 'revoked'.
--     NOTHING else is written. sent_at survives (a revoked row with a NULL sent_at
--     is the signature of a FAILED SEND — isFailedSend — and the codebase reads it
--     everywhere); valid_until survives (enforce_timesheet_link_grace owns that
--     column and is the only rule allowed to set it).
--   • 'used' link that no longer matches -> NOT TOUCHED. A submission happened.
--     Retiring it would erase the only evidence of who actually filed the hours.
--     A critical alert is raised instead and NO dispatch is queued: a human must
--     decide who worked that shift before another link goes out. This is exactly
--     the Shanice/Deaja case.
--   • 'revoked' / 'expired' mismatches are left alone — they are already inert.
--
-- KNOWN INTERACTION, ACCEPTED DELIBERATELY. Revoking an 'issued' row whose sent_at
-- is NULL trips the existing trg_alert_on_link_send_failure, which reads
-- revoked-and-never-sent as a failed send. That trigger's own comment already
-- anticipates it ("bulk cleanup of duplicate rows revokes unsent links too, and
-- that is not a failure") and its first guard suppresses the alert whenever the LLC
-- has sent any link successfully in the previous 6 hours, which is the normal case.
-- The alternative — stamping sent_at, or inventing a new status — would corrupt the
-- one signal five other code paths depend on. So the row is left exactly as the
-- spec requires and the occasional extra alert is the cheaper mistake.
--
-- THE TRIGGER NEVER CALLS net.http_post. It enqueues. See the dispatch-queue
-- migration for why a per-row HTTP post is the wrong shape for a bulk import.
-- ============================================================================

-- ── WHICH PAY PERIOD COUNTS AS "OPEN" ───────────────────────────────────────
-- Careful: every row in pay_period carries status='open' on this database, years
-- into the future (verified 2026-09-01). So "the shift falls in SOME open period"
-- is true for almost every date and is no guard at all — a bulk import of next
-- quarter's schedule would enqueue every row in it.
--
-- The guard that actually holds is the OPEN PERIOD CONTAINING TODAY: the one
-- payroll is currently working, the only one a link can still be submitted
-- against, and the same period the issuer's own catch-up floor is derived from
-- (catchUpFloor in _shared/timesheetLinkGuards.ts). Today is a PACIFIC calendar
-- date — Postgres runs in UTC, so `current_date` would roll forward to tomorrow
-- between ~16:00 PT and midnight. See rule 10 in CLAUDE.md.
create or replace function public.current_open_pay_period()
returns table (period_start date, period_end date, lock_at timestamptz)
language sql
stable
security definer
set search_path to 'public'
as $$
  select p.period_start, p.period_end, p.lock_at
    from pay_period p
   where (now() at time zone 'America/Los_Angeles')::date between p.period_start and p.period_end
     and coalesce(p.status, 'open') = 'open'
   order by p.period_start
   limit 1;
$$;

comment on function public.current_open_pay_period() is
  'The open pay period containing today''s PACIFIC date, or no rows. The single '
  'definition of "the open pay period" shared by the reassignment trigger and '
  'check_missing_timesheet_links().';

-- ============================================================================
-- tg_timesheet_link_on_schedule_change()
-- ============================================================================
create or replace function public.tg_timesheet_link_on_schedule_change()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_reason    text;
  v_blocked   boolean := false;
  v_used_id   uuid;
  v_submitter text;
  v_board     text;
  v_home      text;
  v_fac       uuid;
  v_llc       text;
  v_revoked   int := 0;
begin
  -- An empty slot has nobody to email. Clearing staff_id off a shift is handled by
  -- the next edit that puts somebody on it.
  if NEW.staff_id is null then return NEW; end if;

  if TG_OP = 'INSERT' then
    -- Only BACK-DATED inserts. A shift added ahead of its start is what PASS 1 of
    -- the issuer exists for and needs no help; a shift added after its start time
    -- has already passed is the row PASS 1 can never see again.
    if NEW.shift_start >= now() then return NEW; end if;
    v_reason := 'backdated_insert';
  else
    -- Only a REAL change of who or where. An UPDATE that rewrites the same values
    -- (a save with no edit, a bulk touch) must do nothing at all.
    if NEW.staff_id     is not distinct from OLD.staff_id
   and NEW.facility_id  is not distinct from OLD.facility_id then
      return NEW;
    end if;
    v_reason := case when NEW.staff_id is distinct from OLD.staff_id
                     then 'staff_changed' else 'facility_changed' end;
  end if;

  -- Everything below is bookkeeping. It must NEVER be the reason a scheduler
  -- cannot save the board, so a failure here degrades to a warning.
  begin
    if TG_OP = 'UPDATE' then
      -- ── A CONSUMED LINK BLOCKS EVERYTHING ─────────────────────────────────
      -- status 'used' means the portal accepted a submission against this shift
      -- under the OLD caregiver or the OLD home. Do not retire it, do not queue a
      -- replacement: somebody's approved hours are attached to it and a human has
      -- to decide whose day this was.
      select tl.id,
             nullif(trim(coalesce(su.first_name, '') || ' ' || coalesce(su.last_name, '')), '')
        into v_used_id, v_submitter
        from timesheet_link tl
        left join staff su on su.id = tl.staff_id
       where tl.schedule_assignment_id = NEW.id
         and tl.status = 'used'
         and (tl.staff_id <> NEW.staff_id or tl.facility_id <> NEW.facility_id)
       order by tl.used_at desc nulls last
       limit 1;

      if v_used_id is not null then
        v_blocked := true;

        select nullif(trim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')), '')
          into v_board from staff s where s.id = NEW.staff_id;
        select f.display_name, f.id, f.llc_id
          into v_home, v_fac, v_llc from facility f where f.id = NEW.facility_id;

        insert into system_alert (
          alert_type, alert_domain, severity, notify_roles, context_key,
          title, description, action_url, facility_id, llc_id,
          source_entity_type, source_entity_id, triggered_at, triggered_by_action,
          escalation_status)
        values (
          'timesheet_link_submitted_by_other', 'workforce', 'critical',
          array['executive_director', 'office_manager', 'home_director', 'accounting_manager'],
          'link_submitted_by_other:' || NEW.id::text,
          'A time report was submitted by someone no longer on this shift — '
            || to_char(NEW.service_date, 'FMMon FMDD'),
          coalesce(v_submitter, 'Another caregiver')
            || ' submitted a time report for the ' || to_char(NEW.service_date, 'FMMon FMDD')
            || ' shift at ' || coalesce(v_home, 'an unknown home')
            || ' using a link issued before the shift was reassigned. The board now shows '
            || coalesce(v_board, 'a different caregiver')
            || '. That submission may be on the wrong home and the wrong LLC, and it may '
            || 'already be approved. NO replacement link has been sent: decide who actually '
            || 'worked this shift first, then send the link from the scheduling board.',
          '/timesheets', v_fac, v_llc,
          'schedule_assignment', NEW.id::text, now(),
          'tg_timesheet_link_on_schedule_change', 'none')
        on conflict (context_key) where resolved_at is null
        do update set description = excluded.description,
                      triggered_at = now(), updated_at = now();
      end if;

      -- ── RETIRE THE STALE ISSUED LINKS ─────────────────────────────────────
      -- status is the ONLY column written. sent_at and valid_until are untouched
      -- on purpose — see the header.
      update timesheet_link tl
         set status = 'revoked'
       where tl.schedule_assignment_id = NEW.id
         and tl.status = 'issued'
         and (tl.staff_id <> NEW.staff_id or tl.facility_id <> NEW.facility_id);
      get diagnostics v_revoked = row_count;
    end if;

    -- ── ENQUEUE ───────────────────────────────────────────────────────────────
    if v_blocked then return NEW; end if;
    if not exists (select 1 from current_open_pay_period() p
                    where NEW.service_date between p.period_start and p.period_end) then
      return NEW;
    end if;

    insert into timesheet_link_dispatch (schedule_assignment_id, reason)
    values (NEW.id, v_reason)
    on conflict (schedule_assignment_id) where status = 'queued' do nothing;

  exception when others then
    raise warning 'tg_timesheet_link_on_schedule_change failed for assignment % : %',
      NEW.id, sqlerrm;
  end;

  return NEW;
end;
$$;

comment on function public.tg_timesheet_link_on_schedule_change() is
  'Retires timesheet_link rows stranded by a staff/facility change and queues a '
  'replacement send. Never touches a used link. Never calls net.http_post.';

-- Idempotent install.
drop trigger if exists trg_timesheet_link_on_schedule_change on public.schedule_assignment;
create trigger trg_timesheet_link_on_schedule_change
  after insert or update of staff_id, facility_id
  on public.schedule_assignment
  for each row
  execute function public.tg_timesheet_link_on_schedule_change();

notify pgrst, 'reload schema';

-- ── Teardown ────────────────────────────────────────────────────────────────
-- drop trigger if exists trg_timesheet_link_on_schedule_change on public.schedule_assignment;

-- ── Observability ────────────────────────────────────────────────────────────
-- Shifts whose live link belongs to somebody else (the population this closes):
--   select sa.id, sa.service_date, sa.staff_id as on_board, tl.staff_id as link_holder,
--          tl.status, tl.sent_at
--     from schedule_assignment sa
--     join timesheet_link tl on tl.schedule_assignment_id = sa.id
--    where tl.status in ('issued','used') and tl.staff_id <> sa.staff_id
--    order by sa.service_date desc;
--
-- Open "submitted by someone else" alerts:
--   select * from system_alert
--    where alert_type = 'timesheet_link_submitted_by_other' and resolved_at is null;
