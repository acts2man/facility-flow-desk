-- ============================================================================
-- A timesheet_link must never disagree with the shift it names
-- ============================================================================
-- WHAT WAS ACTUALLY WRONG (measured on production, 2026-09-19)
--
-- 65 timesheet_link rows carry a staff_id, facility_id or llc_id that does not
-- match the schedule_assignment they point at. 19 of them had been USED — a
-- caregiver signed, correctly and under their own name, against somebody else's
-- shift.
--
-- It is NOT a crossing bug in the issuer. issue-timesheet-links writes
-- schedule_assignment_id, staff_id and facility_id from the SAME row, and every
-- one of the 65 was correct when it was written: all 65 have a staff_id or
-- facility_id change on their assignment in audit_log dated AFTER the link's
-- created_at. Zero have none.
--
--   Verified with:
--     select count(*) from (…mismatched links…) m
--      where not exists (select 1 from audit_log a
--                         where a.entity_type='schedule_assignment'
--                           and a.entity_id = m.sa_id::text
--                           and a.occurred_at > m.created_at
--                           and (a.field_changes ? 'staff_id'
--                             or a.field_changes ? 'facility_id'));   -- → 0
--
-- The clustering at 16:00:0x is the 4 PM PT staging run minting the next day's
-- links in one batch — both halves of a "swap" share a created_at because both
-- shifts were staged together, not because anything was crossed between them.
-- The crossing happened later, on the board. The clearest case: assignments
-- 800e5144 (Abounding Peace) and c4aed31c (Legacy Lane II), both 2026-08-31.
-- Links minted 08/30 16:00 — Deaja on one, Shanice on the other, both correct.
-- On 08/31 at 10:58:45 and 10:58:56 a scheduler swapped the two people between
-- the two homes. Eleven seconds, and both links were wrong.
--
-- SO THE DEFECT IS THE SNAPSHOT, AND THE THREE PLACES THAT NEVER RE-ASKED:
--   1. timesheet_link stores its own staff_id/facility_id/llc_id and nothing
--      keeps them in step with the board.
--   2. issue-timesheet-links read the shift once, at the top of the run, and
--      inserted minutes later — a narrow window in which it could bake a
--      reassignment into a NEW row. (Now re-read immediately before the insert.)
--   3. timesheet-portal never compared the token to the board at submit time,
--      and never even consulted the `linkRevoked` flag it already computed. A
--      revoked link submitted exactly as happily as a live one — timesheet_link
--      aaf9577e was revoked 2026-09-18 18:13 and submitted at 19:24. (Now both
--      are refused; see THE STALE-TOKEN REFUSAL in that function.)
--
-- This migration is the third answer, at the database, where nothing routes
-- around it: a wrong link fails LOUDLY at write time instead of surfacing weeks
-- later in a payroll review.
--
-- NOTHING HERE TOUCHES THE EXISTING 65 ROWS. They are reported, not repaired —
-- some are attached to paid timecards and only their owner can decide what
-- happens to those.
-- ============================================================================

-- ============================================================================
-- enforce_timesheet_link_identity() — the write-time refusal
-- ============================================================================
-- WHAT IT CHECKS: staff_id and facility_id against the schedule_assignment the
-- row references, and llc_id against that facility's llc_id (the LLC chain rule
-- in CLAUDE.md §3 — llc is derived from Assignment → Facility → llc_id, never
-- stored independently).
--
-- WHEN IT CHECKS — and this distinction is load-bearing:
--
--   • INSERT — always. This is where a wrong row is born, and there is no
--     legitimate reason to write one.
--
--   • UPDATE — only when schedule_assignment_id, staff_id, facility_id or
--     llc_id is itself being changed, i.e. when the row is being RE-POINTED.
--
-- An UPDATE that touches only status / sent_at / used_at / valid_until on an
-- ALREADY-mismatched row must still succeed, for three reasons, each of which
-- would otherwise be a worse bug than the one this fixes:
--
--   1. tg_timesheet_link_on_schedule_change() revokes stale links by setting
--      status='revoked' on rows that are, by definition, already mismatched.
--      Refusing that write would leave every stale link LIVE — and because that
--      trigger runs on schedule_assignment, the raise would surface as a
--      scheduler unable to save the board.
--   2. The 65 existing rows have to remain closable by hand.
--   3. The portal stamps used_at/status on submit. That write is now blocked
--      in the portal itself, where the caregiver can be told why; blocking it
--      here as well would only turn a clear refusal into a 500.
--
-- A status change cannot make a matching row wrong, so nothing is lost.
create or replace function public.enforce_timesheet_link_identity()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_staff uuid;
  v_fac   uuid;
  v_llc   text;
begin
  if TG_OP = 'UPDATE'
     and NEW.schedule_assignment_id is not distinct from OLD.schedule_assignment_id
     and NEW.staff_id               is not distinct from OLD.staff_id
     and NEW.facility_id            is not distinct from OLD.facility_id
     and NEW.llc_id                 is not distinct from OLD.llc_id then
    return NEW;
  end if;

  select sa.staff_id, sa.facility_id, f.llc_id
    into v_staff, v_fac, v_llc
    from schedule_assignment sa
    left join facility f on f.id = sa.facility_id
   where sa.id = NEW.schedule_assignment_id;

  -- No shift, nothing to check against. The foreign key already refuses a link
  -- that points nowhere, so this is unreachable in practice; it is here so the
  -- guard can never be the thing that raises on a row the FK would have caught
  -- with a better message.
  if not found then return NEW; end if;

  if NEW.staff_id is distinct from v_staff then
    raise exception
      'timesheet_link staff_id % does not match schedule_assignment % (staff_id %)',
      NEW.staff_id, NEW.schedule_assignment_id, v_staff
      using errcode = 'check_violation',
            hint = 'A link''s staff_id must come from its own schedule_assignment row. '
                   'If the shift was reassigned, issue a new link for the caregiver now on it.';
  end if;

  if NEW.facility_id is distinct from v_fac then
    raise exception
      'timesheet_link facility_id % does not match schedule_assignment % (facility_id %)',
      NEW.facility_id, NEW.schedule_assignment_id, v_fac
      using errcode = 'check_violation',
            hint = 'A link''s facility_id must come from its own schedule_assignment row.';
  end if;

  -- llc_id is checked only when the facility actually resolves to one. An LLC
  -- that has not been set on the home is a facility-data problem, not a reason
  -- to refuse a link.
  if v_llc is not null and NEW.llc_id is distinct from v_llc then
    raise exception
      'timesheet_link llc_id % does not match facility % (llc_id %)',
      NEW.llc_id, NEW.facility_id, v_llc
      using errcode = 'check_violation',
            hint = 'LLC is derived from Assignment -> Facility -> llc_id. See CLAUDE.md rule 3.';
  end if;

  return NEW;
end;
$$;

comment on function public.enforce_timesheet_link_identity() is
  'Refuses any timesheet_link whose staff_id, facility_id or llc_id disagrees with '
  'the schedule_assignment it references. Checks every INSERT; on UPDATE only when '
  'those columns (or schedule_assignment_id) are themselves changed, so revoking a '
  'stale link and stamping used_at both still work.';

drop trigger if exists trg_timesheet_link_identity on public.timesheet_link;
create trigger trg_timesheet_link_identity
  before insert or update on public.timesheet_link
  for each row
  execute function public.enforce_timesheet_link_identity();

-- ============================================================================
-- check_mismatched_timesheet_links() — the morning detector
-- ============================================================================
-- Same shape as check_ach_enrollment_gaps(): p_dry_run defaults to TRUE, the
-- findings are returned either way, conditional severity, and open alerts
-- self-resolve the moment the finding stops being true.
--
-- SEVERITY, and why there are three:
--   critical — the link was USED. A time report exists, filed by the wrong
--              person against this shift. It may already be approved or paid.
--   warning  — the link is still LIVE ('issued'). A wrong link is sitting in
--              somebody's inbox right now and can still be submitted.
--   info     — already revoked and never used. The reassignment trigger did its
--              job; the row is inert history. Reported because the brief is to
--              flag ANY disagreement, kept quiet because alerting loudly on the
--              system's own correct cleanup is how detectors get ignored.
--
-- FIRST REAL RUN OPENS ONE ALERT PER MISMATCHED LINK — 65 on 2026-09-19:
-- 19 critical, 17 warning, 29 info. Run it dry first and clear the backlog.
create or replace function public.check_mismatched_timesheet_links(p_dry_run boolean default true)
returns table (
  link_id uuid, schedule_assignment_id uuid, service_date date, home text, llc_id text,
  link_holder text, on_board text, mismatch_on text, link_status text,
  used boolean, timecard_id uuid, timecard_status text, paid boolean, severity text
)
language plpgsql
security definer
set search_path to 'public'
as $$
#variable_conflict use_column
declare r record;
begin
  drop table if exists _link_mismatch;
  create temp table _link_mismatch on commit drop as
  select tl.id                      as link_id,
         tl.schedule_assignment_id  as sa_id,
         sa.service_date            as service_date,
         coalesce(f.display_name, '(unknown home)') as home,
         sa.facility_id             as sched_fac,
         f.llc_id                   as llc,
         nullif(trim(coalesce(ls.first_name,'') || ' ' || coalesce(ls.last_name,'')), '') as link_holder,
         nullif(trim(coalesce(bs.first_name,'') || ' ' || coalesce(bs.last_name,'')), '') as on_board,
         trim(
           case when tl.staff_id    is distinct from sa.staff_id    then 'staff '    else '' end ||
           case when tl.facility_id is distinct from sa.facility_id then 'facility ' else '' end ||
           case when tl.llc_id      is distinct from f.llc_id       then 'llc'       else '' end
         )                          as mismatch_on,
         tl.status                  as link_status,
         (tl.used_at is not null)   as used,
         tc.id                      as timecard_id,
         tc.status                  as timecard_status,
         (tc.contractor_payment_id is not null) as paid,
         case when tl.used_at is not null then 'critical'
              when tl.status = 'issued'   then 'warning'
              else 'info' end       as severity
    from timesheet_link tl
    join schedule_assignment sa on sa.id = tl.schedule_assignment_id
    left join facility f  on f.id  = sa.facility_id
    left join staff    ls on ls.id = tl.staff_id
    left join staff    bs on bs.id = sa.staff_id
    -- The timecard is looked up by the LINK's staff and facility, because that is
    -- exactly how timesheet-portal writes one: row = { link.staff_id,
    -- link.facility_id, sa.service_date }. Looking it up by the board's caregiver
    -- would find the wrong row, or none, which is the whole failure being reported.
    left join timecard tc on tc.staff_id    = tl.staff_id
                         and tc.facility_id = tl.facility_id
                         and tc.work_date   = sa.service_date
   where tl.staff_id    is distinct from sa.staff_id
      or tl.facility_id is distinct from sa.facility_id
      or tl.llc_id      is distinct from f.llc_id;

  if not p_dry_run then
    for r in select * from _link_mismatch loop
      insert into system_alert (
        alert_type, alert_domain, severity, notify_roles, context_key,
        title, description, action_url, facility_id, llc_id,
        source_entity_type, source_entity_id, triggered_at, triggered_by_action,
        escalation_status)
      values (
        'timesheet_link_mismatch', 'workforce', r.severity,
        array['executive_director', 'accounting_manager'],
        'timesheet_link_mismatch:' || r.link_id::text,
        'Timesheet link belongs to the wrong person — '
          || coalesce(r.link_holder, 'unknown caregiver') || ', ' || to_char(r.service_date, 'FMMon FMDD'),
        'The ' || to_char(r.service_date, 'FMMon FMDD') || ' shift at ' || r.home
          || ' is assigned to ' || coalesce(r.on_board, 'nobody')
          || ', but its timesheet link was issued to ' || coalesce(r.link_holder, 'an unknown caregiver')
          || ' (mismatch on ' || coalesce(nullif(r.mismatch_on, ''), 'identity') || ', link ' || r.link_status || '). '
          || case
               when r.timecard_id is null and r.link_status = 'issued'
                 then 'It has NOT been used yet — revoke it and send the caregiver on the board their own link.'
               when r.timecard_id is null
                 then 'It was never used and is already inert; no action needed unless the board is wrong.'
               when r.paid
                 then 'A time report WAS filed against it and has ALREADY BEEN PAID (timecard '
                      || r.timecard_id::text || '). Do not adjust it here — this needs a payroll decision.'
               else 'A time report WAS filed against it and is currently ' || coalesce(r.timecard_status, 'unknown')
                      || ' (timecard ' || r.timecard_id::text || '). Decide who actually worked this shift before approving it.'
             end
          || ' This alert closes itself once the link and the shift agree.',
        '/timesheets', r.sched_fac,
        r.llc, 'timesheet_link', r.link_id::text, now(),
        'check_mismatched_timesheet_links', 'none')
      on conflict (context_key) where resolved_at is null
      do update set description = excluded.description,
                    severity = excluded.severity,
                    triggered_at = now(), updated_at = now();
    end loop;

    update system_alert a
       set resolved_at = now(), resolved_by = 'system',
           resolved_notes = 'This timesheet link now agrees with the shift it points at, or it no longer exists.',
           updated_at = now()
     where a.alert_type = 'timesheet_link_mismatch'
       and a.resolved_at is null
       and not exists (select 1 from _link_mismatch g
                        where 'timesheet_link_mismatch:' || g.link_id::text = a.context_key);
  end if;

  return query
    select g.link_id, g.sa_id, g.service_date, g.home, g.llc,
           g.link_holder, g.on_board, g.mismatch_on, g.link_status,
           g.used, g.timecard_id, g.timecard_status, g.paid, g.severity
      from _link_mismatch g
     order by (g.severity = 'critical') desc, g.service_date desc;
end;
$$;

comment on function public.check_mismatched_timesheet_links(boolean) is
  'Flags every timesheet_link whose staff_id, facility_id or llc_id disagrees with '
  'the schedule_assignment it references. critical when the link was used, warning '
  'when it is still live, info when already revoked. Alerts self-resolve. '
  'p_dry_run defaults to true.';

-- ── THE MORNING JOB ─────────────────────────────────────────────────────────
-- 15:32 UTC = 08:32 PT, inside the same morning window as the other detectors
-- (pay-period coverage 15:20, ACH gaps 15:25, orphaned links 15:35, missing
-- links 15:40) and ahead of promote-alerts-to-tasks at 15:45 and
-- send-alert-task-emails at 15:50, so a finding reaches a task and an inbox the
-- same morning it is raised.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'check-mismatched-timesheet-links') then
    perform cron.unschedule('check-mismatched-timesheet-links');
  end if;
  perform cron.schedule(
    'check-mismatched-timesheet-links',
    '32 15 * * *',
    $job$ select public.check_mismatched_timesheet_links(false); $job$
  );
end
$$;

notify pgrst, 'reload schema';

-- ── Teardown ────────────────────────────────────────────────────────────────
-- drop trigger if exists trg_timesheet_link_identity on public.timesheet_link;
-- select cron.unschedule('check-mismatched-timesheet-links');

-- ── Observability ────────────────────────────────────────────────────────────
--   select * from check_mismatched_timesheet_links();          -- dry run, no writes
--   select * from system_alert
--    where alert_type = 'timesheet_link_mismatch' and resolved_at is null;
