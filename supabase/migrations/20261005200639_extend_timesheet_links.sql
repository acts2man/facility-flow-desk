-- ============================================================================
-- Extend deadline — a safe way for a person to push out a timesheet link's expiry
-- ============================================================================
-- THE PROBLEM
-- valid_until on timesheet_link is owned by two BEFORE INSERT triggers:
--   • set_timesheet_link_expiry    — period_end + 2 days 06:59 PT, floor now()+24h
--   • enforce_timesheet_link_grace — runs after it and has the last word:
--                                    later of shift_end + 24h and the OPEN period's
--                                    lock_at
-- For a shift in a period that is no longer 'open', the grace trigger falls back to
-- shift_end + 24h, which is already in the past. So "Resend link" on such a shift
-- inserts a row that is born expired: links resent on 10/02 still read
-- "Expired Oct 4". The only fix so far has been a hand-written UPDATE.
--
-- WHAT THIS ADDS
--   preview_extend_timesheet_links(ids)              read-only, what WOULD happen
--   extend_timesheet_links(ids, valid_until, reason) does it
-- Both require has_finance_access() (42501 otherwise).
--
-- RULES extend_timesheet_links ENFORCES
--   • p_valid_until must be in the future and no more than 14 days out.
--   • A reason of at least 3 characters is required.
--   • A shift that has ANY 'used' link is skipped whole (skipped_used): somebody
--     already submitted through it, and a second live link invites a second
--     submission for the same day.
--   • A shift whose caregiver already has a timecard for that day — any status,
--     any home, or a timecard pointing at this shift — is skipped whole
--     (skipped_has_timecard). Hours already exist; a live link would invite a
--     second set, and possibly a second payment. A REJECTED card is skipped too:
--     the reject flow issues its own correction link.
--   • A shift that has not ended yet is skipped (skipped_not_ended). Links for
--     future shifts are the hourly issuer's job; a hand-made one would only
--     confuse which token the caregiver should use.
--   • Only 'issued' links whose staff_id and facility_id still match the board are
--     extended. A link that belongs to whoever WAS on the shift is never revived,
--     and 'revoked'/'expired' rows are never touched (the portal refuses them
--     whatever valid_until says).
--   • A link is never SHORTENED: one already valid past p_valid_until is left alone.
--   • A shift with NO link row at all gets one (staff_id and facility_id from
--     schedule_assignment, llc_id from Assignment -> Facility -> llc_id, CLAUDE.md
--     rule 3), and is then UPDATEd to p_valid_until, because the insert triggers
--     overwrite whatever the insert asked for. The new row has sent_at NULL: nobody
--     has been emailed. "Resend link" re-sends a live token when one exists, so
--     that button is how the caregiver actually receives it.
--   • One audit_log row per link touched: who, when, old expiry, new expiry, reason.
--
-- WHAT IT NEVER DOES
--   • Sends email. No net.http_post, no queue insert, no sent_at write.
--   • Touches timecard, contractor_payment, check_register, pay_period or any other
--     money or payroll table. contractor_payment is READ, only to warn.
--   • Reopens a pay period.
--
-- CONCURRENCY. extend_timesheet_links locks the schedule_assignment rows, then
-- every existing timesheet_link row on them, before deciding anything, so two
-- people pressing Extend on the same shift cannot both create a link, and the
-- portal cannot flip a link to 'used' between the check and the write.
--
-- PRIVILEGES. Supabase's default privileges grant EXECUTE on every new function
-- in public to anon, authenticated and service_role. So the grants below are
-- explicit: the two public functions are revoked from PUBLIC and anon and
-- granted to authenticated and service_role; the internal helper is revoked from
-- all four and is callable only by its owner (i.e. from inside the two
-- SECURITY DEFINER functions). search_path is 'public, pg_temp' so a temp table
-- can never shadow a real one inside a SECURITY DEFINER body. timesheet-portal refuses every submission once the
--     shift's period is not 'open' or its lock_at has passed, WHATEVER the link
--     says. Both functions return period_status and period_lock_at so the screen
--     can say so before anyone confirms.
-- ============================================================================

-- ── The shared plan: what each requested shift is, and what would be done ────
-- Internal. Not granted to anyone; the two public functions call it.
create or replace function public._timesheet_link_extend_plan(p_assignment_ids uuid[])
returns table (
  assignment_id       uuid,
  service_date        date,
  staff_id            uuid,
  caregiver_name      text,
  facility_id         uuid,
  facility_name       text,
  llc_id              text,
  plan                text,
  issued_link_count   int,
  old_valid_until     timestamptz,
  period_start        date,
  period_end          date,
  period_status       text,
  period_lock_at      timestamptz,
  paid_this_period    boolean,
  paid_count          int,
  paid_total          numeric
)
language sql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
  with req as (
    select distinct u.id from unnest(p_assignment_ids) as u(id) where u.id is not null
  ),
  base as (
    select r.id as assignment_id, sa.id as sa_id, sa.service_date, sa.staff_id, sa.facility_id,
           sa.status as sa_status, sa.shift_end, f.display_name as facility_name, f.llc_id,
           exists (
             select 1 from timecard tc
              where tc.schedule_assignment_id = sa.id
                 or (tc.staff_id = sa.staff_id and tc.work_date = sa.service_date)
           ) as has_timecard,
           nullif(trim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')), '') as caregiver_name
      from req r
      left join schedule_assignment sa on sa.id = r.id
      left join facility f on f.id = sa.facility_id
      left join staff s on s.id = sa.staff_id
  ),
  links as (
    select b.assignment_id,
           count(tl.id)                                                   as all_count,
           count(tl.id) filter (where tl.status = 'used')                 as used_count,
           count(tl.id) filter (where tl.status = 'issued'
                                  and tl.staff_id = b.staff_id
                                  and tl.facility_id = b.facility_id)     as issued_count,
           max(tl.valid_until) filter (where tl.status = 'issued'
                                  and tl.staff_id = b.staff_id
                                  and tl.facility_id = b.facility_id)     as issued_until
      from base b
      left join timesheet_link tl on tl.schedule_assignment_id = b.assignment_id
     group by b.assignment_id
  )
  select b.assignment_id, b.service_date, b.staff_id, b.caregiver_name, b.facility_id,
         b.facility_name, b.llc_id,
         case
           when b.sa_id is null                  then 'skip_not_found'
           when l.used_count > 0                 then 'skip_used'
           when b.has_timecard                   then 'skip_has_timecard'
           when b.sa_status = 'cancelled'        then 'skip_cancelled'
           when b.staff_id is null               then 'skip_no_caregiver'
           when b.shift_end > now()              then 'skip_not_ended'
           when l.issued_count > 0               then 'extend'
           when l.all_count = 0 and b.llc_id is null then 'skip_no_llc'
           when l.all_count = 0                  then 'create'
           else 'skip_no_issued_link'
         end,
         l.issued_count::int,
         l.issued_until,
         pp.period_start, pp.period_end, pp.status, pp.lock_at,
         coalesce(pay.cnt, 0) > 0,
         coalesce(pay.cnt, 0)::int,
         coalesce(pay.total, 0)
    from base b
    join links l on l.assignment_id = b.assignment_id
    left join lateral (
      select p.period_start, p.period_end, p.status, p.lock_at
        from pay_period p
       where b.service_date between p.period_start and p.period_end
       order by p.period_start
       limit 1
    ) pp on true
    -- The advance-paid case: a payment to this caregiver already covers the pay
    -- period this shift falls in. Reimbursements and mileage are not pay for days
    -- worked, so they do not count. Read-only.
    left join lateral (
      select count(*) as cnt, sum(cp.net_amount) as total
        from contractor_payment cp
       where cp.staff_id = b.staff_id
         and cp.status <> 'voided'
         and cp.payment_type not in ('reimbursement', 'transportation')
         and b.service_date between cp.period_start and cp.period_end
    ) pay on b.staff_id is not null;
$$;

revoke all on function public._timesheet_link_extend_plan(uuid[]) from public, anon, authenticated, service_role;

-- ── Preview: read-only ───────────────────────────────────────────────────────
create or replace function public.preview_extend_timesheet_links(p_assignment_ids uuid[])
returns table (
  assignment_id       uuid,
  service_date        date,
  caregiver_name      text,
  facility_name       text,
  plan                text,
  issued_link_count   int,
  old_valid_until     timestamptz,
  period_start        date,
  period_end          date,
  period_status       text,
  period_lock_at      timestamptz,
  paid_this_period    boolean,
  paid_count          int,
  paid_total          numeric
)
language plpgsql
stable
security definer
set search_path to 'public', 'pg_temp'
as $$
begin
  if not has_finance_access() then
    raise exception 'Only finance users can extend timesheet link deadlines.'
      using errcode = '42501';
  end if;
  if p_assignment_ids is null or cardinality(p_assignment_ids) = 0 then
    raise exception 'Pick at least one shift.' using errcode = '22023';
  end if;
  if cardinality(p_assignment_ids) > 200 then
    raise exception 'At most 200 shifts at a time.' using errcode = '22023';
  end if;

  return query
    select p.assignment_id, p.service_date, p.caregiver_name, p.facility_name, p.plan,
           p.issued_link_count, p.old_valid_until, p.period_start, p.period_end,
           p.period_status, p.period_lock_at, p.paid_this_period, p.paid_count, p.paid_total
      from _timesheet_link_extend_plan(p_assignment_ids) p
     order by p.service_date nulls last, p.caregiver_name;
end;
$$;

revoke all on function public.preview_extend_timesheet_links(uuid[]) from public, anon;
grant execute on function public.preview_extend_timesheet_links(uuid[]) to authenticated, service_role;

-- ── Extend ───────────────────────────────────────────────────────────────────
create or replace function public.extend_timesheet_links(
  p_assignment_ids uuid[],
  p_valid_until    timestamptz,
  p_reason         text
)
returns table (
  assignment_id     uuid,
  service_date      date,
  caregiver_name    text,
  facility_name     text,
  result            text,
  link_count        int,
  old_valid_until   timestamptz,
  new_valid_until   timestamptz,
  period_status     text,
  period_lock_at    timestamptz,
  paid_this_period  boolean,
  message           text
)
language plpgsql
volatile
security definer
set search_path to 'public', 'pg_temp'
as $$
declare
  v_actor_id    uuid := auth.uid();
  v_claims      jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  v_actor_email text;
  v_actor_name  text;
  v_reason      text := nullif(trim(coalesce(p_reason, '')), '');
  r             record;
  l             record;
  v_new_id      uuid;
  v_token       text;
  v_n           int;
begin
  if not has_finance_access() then
    raise exception 'Only finance users can extend timesheet link deadlines.'
      using errcode = '42501';
  end if;
  if p_assignment_ids is null or cardinality(p_assignment_ids) = 0 then
    raise exception 'Pick at least one shift.' using errcode = '22023';
  end if;
  if cardinality(p_assignment_ids) > 200 then
    raise exception 'At most 200 shifts at a time.' using errcode = '22023';
  end if;
  if p_valid_until is null or p_valid_until <= now() then
    raise exception 'The new deadline must be in the future.' using errcode = '22023';
  end if;
  if p_valid_until > now() + interval '14 days' then
    raise exception 'The new deadline cannot be more than 14 days from now.' using errcode = '22023';
  end if;
  if v_reason is null or length(v_reason) < 3 then
    raise exception 'A reason is required.' using errcode = '22023';
  end if;

  if v_actor_id is not null then
    select up.email,
           coalesce(nullif(trim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
                    nullif(trim(up.display_name), ''))
      into v_actor_email, v_actor_name
      from user_profile up where up.id = v_actor_id;
  end if;
  v_actor_email := coalesce(v_actor_email, v_claims ->> 'email');
  v_actor_name  := coalesce(v_actor_name, v_actor_email, 'Unknown User');

  -- Lock the shifts, then every existing link on them, BEFORE deciding anything.
  -- The shift lock serialises two concurrent Extend presses on one shift (so a
  -- no-link shift cannot get two links); the link lock stops the portal flipping
  -- one to 'used' between the check and the write.
  perform 1 from schedule_assignment sa
   where sa.id = any(p_assignment_ids)
   order by sa.id
     for update;
  perform 1 from timesheet_link tl
   where tl.schedule_assignment_id = any(p_assignment_ids)
   order by tl.id
     for update;

  for r in
    select * from _timesheet_link_extend_plan(p_assignment_ids) p
     order by p.service_date nulls last, p.caregiver_name
  loop
    assignment_id    := r.assignment_id;
    service_date     := r.service_date;
    caregiver_name   := r.caregiver_name;
    facility_name    := r.facility_name;
    period_status    := r.period_status;
    period_lock_at   := r.period_lock_at;
    paid_this_period := r.paid_this_period;
    old_valid_until  := r.old_valid_until;
    new_valid_until  := null;
    link_count       := 0;

    if r.plan = 'extend' then
      for l in
        select tl.id, tl.valid_until from timesheet_link tl
         where tl.schedule_assignment_id = r.assignment_id
           and tl.status = 'issued'
           and tl.staff_id = r.staff_id
           and tl.facility_id = r.facility_id
           and tl.valid_until < p_valid_until
      loop
        update timesheet_link set valid_until = p_valid_until where id = l.id;
        insert into audit_log (occurred_at, actor_id, actor_email, actor_name, source,
                               event_category, action, entity_type, entity_id,
                               field_changes, notes)
        values (now(), v_actor_id, v_actor_email, v_actor_name, 'user',
                'mutation', 'timesheet_link_extend', 'timesheet_link', l.id::text,
                jsonb_build_object(
                  'valid_until', jsonb_build_object('old', l.valid_until, 'new', p_valid_until),
                  'schedule_assignment_id', r.assignment_id),
                v_reason);
        link_count := link_count + 1;
      end loop;

      if link_count = 0 then
        result  := 'skipped_already_later';
        message := 'The link already works past the new deadline. Nothing was changed.';
      else
        result          := 'extended';
        new_valid_until := p_valid_until;
        message         := 'Deadline extended. No email was sent; use Resend link to email it.';
      end if;

    elsif r.plan = 'create' then
      v_token := replace(gen_random_uuid()::text, '-', '')
              || left(replace(gen_random_uuid()::text, '-', ''), 8);
      insert into timesheet_link (token, schedule_assignment_id, staff_id, facility_id, llc_id,
                                  valid_from, valid_until, status)
      values (v_token, r.assignment_id, r.staff_id, r.facility_id, r.llc_id,
              now(), p_valid_until, 'issued')
      returning id into v_new_id;
      -- The BEFORE INSERT triggers just overwrote valid_until. Set it for real.
      update timesheet_link set valid_until = p_valid_until where id = v_new_id;

      insert into audit_log (occurred_at, actor_id, actor_email, actor_name, source,
                             event_category, action, entity_type, entity_id,
                             field_changes, notes)
      values (now(), v_actor_id, v_actor_email, v_actor_name, 'user',
              'mutation', 'timesheet_link_extend_create', 'timesheet_link', v_new_id::text,
              jsonb_build_object(
                'valid_until', jsonb_build_object('old', null, 'new', p_valid_until),
                'schedule_assignment_id', r.assignment_id),
              v_reason);

      result          := 'created';
      link_count      := 1;
      new_valid_until := p_valid_until;
      message         := 'This shift had no link. One was created and is live until the new deadline. No email was sent; use Resend link to email it.';

    else
      result := case r.plan
                  when 'skip_used'           then 'skipped_used'
                  when 'skip_has_timecard'   then 'skipped_has_timecard'
                  when 'skip_not_ended'      then 'skipped_not_ended'
                  when 'skip_cancelled'      then 'skipped_cancelled'
                  when 'skip_no_caregiver'   then 'skipped_no_caregiver'
                  when 'skip_not_found'      then 'skipped_not_found'
                  when 'skip_no_llc'         then 'skipped_no_llc'
                  else 'skipped_no_issued_link'
                end;
      message := case r.plan
                  when 'skip_used'         then 'A timesheet was already submitted through a link for this shift. Used links are never extended.'
                  when 'skip_has_timecard' then 'This caregiver already has a timecard for this day. No link was created or extended.'
                  when 'skip_not_ended'    then 'The shift has not ended yet. Its link is issued automatically.'
                  when 'skip_cancelled'    then 'The shift is cancelled. No timesheet is owed.'
                  when 'skip_no_caregiver' then 'Nobody is on this shift on the schedule.'
                  when 'skip_not_found'    then 'This shift is not on the schedule.'
                  when 'skip_no_llc'       then 'The home has no LLC, so a link cannot be created.'
                  else 'This shift has links, but none is a live link for the caregiver now on it (they are revoked, or belong to someone who was on it before). Use Resend link.'
                end;
    end if;

    return next;
  end loop;
end;
$$;

revoke all on function public.extend_timesheet_links(uuid[], timestamptz, text) from public, anon;
grant execute on function public.extend_timesheet_links(uuid[], timestamptz, text) to authenticated, service_role;

comment on function public.extend_timesheet_links(uuid[], timestamptz, text) is
  'Extend Deadline on /timesheets Past due. Finance only. Pushes valid_until on the live '
  'issued links of the given shifts (never used, revoked or someone else''s), skips a '
  'shift with a timecard for that caregiver and day or that has not ended, creates a '
  'link for a shift that has none, never shortens, never emails, never touches money '
  'tables. One audit_log row per link. Max 14 days out.';
