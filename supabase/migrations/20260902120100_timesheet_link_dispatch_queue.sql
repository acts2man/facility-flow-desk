-- ============================================================================
-- timesheet_link_dispatch — a QUEUE for "this shift needs a link now"
-- ============================================================================
-- WHY A QUEUE AND NOT A DIRECT SEND
-- The obvious shape for "re-issue the link when the schedule changes" is a row
-- trigger that calls net.http_post. It is the wrong shape. A bulk schedule import,
-- a copy-week, or a restored backup touches hundreds of schedule_assignment rows
-- in one statement, and a per-row http_post would fire hundreds of edge-function
-- invocations with nothing capping them — the same unbounded-loop failure mode
-- that minted 122 duplicate timesheet_link rows in August, moved one layer out.
--
-- So the trigger (see the reassignment migration) only ENQUEUES: one cheap insert,
-- deduplicated by a unique partial index. A separate 5-minute job drains the queue
-- oldest-first with a hard cap of 25 per run. A backlog costs time, never a burst.
--
-- HOW A ROW IS SETTLED
-- pg_net is asynchronous: net.http_post returns a request id, and the reply lands
-- in net._http_response some time later. There is no synchronous HTTP in Postgres,
-- so a row cannot be dispatched and settled in one pass. `request_id` holds the
-- in-flight call and the NEXT drain reads the reply — 5 minutes later, comfortably
-- inside the few hours pg_net keeps responses.
--
--   queued  -> dispatched (request_id set) -> sent     the function issued a link
--                                          -> skipped  the function looked and
--                                                      declined (link_exists,
--                                                      already_submitted,
--                                                      period_closed, no_email …)
--                                          -> queued   a transport failure; retried
--                                          -> failed   3 attempts burned, alerted
--
-- A 'skipped' is a DECISION, not a failure: the targeted send examined the shift
-- and said why. Retrying it would change nothing, so it is terminal and the reason
-- is kept in `detail`.
-- ============================================================================

create extension if not exists pg_cron;
create extension if not exists pg_net;

create table if not exists public.timesheet_link_dispatch (
  id                     uuid primary key default gen_random_uuid(),
  schedule_assignment_id uuid not null
                           references public.schedule_assignment(id) on delete cascade,
  requested_at           timestamptz not null default now(),
  -- Why this shift needs a link. 'reconciliation' is the nightly sweep's reason
  -- (see check_missing_timesheet_links); the other three come from the trigger.
  reason                 text not null,
  attempts               integer not null default 0,
  last_attempt_at        timestamptz,
  status                 text not null default 'queued',
  detail                 text,
  -- The pg_net request id of the call currently in flight, NULL when nothing is
  -- outstanding. Not in the original column list, but unavoidable: pg_net is
  -- asynchronous, so without it there is no way to learn what a dispatch returned.
  request_id             bigint,
  created_at             timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'timesheet_link_dispatch_reason_chk') then
    alter table public.timesheet_link_dispatch
      add constraint timesheet_link_dispatch_reason_chk
      check (reason in ('backdated_insert', 'staff_changed', 'facility_changed', 'reconciliation'));
  end if;
  if not exists (select 1 from pg_constraint where conname = 'timesheet_link_dispatch_status_chk') then
    alter table public.timesheet_link_dispatch
      add constraint timesheet_link_dispatch_status_chk
      check (status in ('queued', 'sent', 'skipped', 'failed'));
  end if;
end
$$;

-- ONE outstanding request per shift, ever. This is what makes the trigger safe to
-- fire on a bulk update and the nightly reconciliation safe to run twice: both
-- insert with ON CONFLICT DO NOTHING against this index. Settled rows (sent /
-- skipped / failed) fall out of the index, so a shift that legitimately needs a
-- second link later can be queued again.
create unique index if not exists uq_timesheet_link_dispatch_queued
  on public.timesheet_link_dispatch (schedule_assignment_id)
  where status = 'queued';

-- The drain reads exactly these two slices: rows awaiting a reply, and rows
-- awaiting a dispatch. Both are oldest-first.
create index if not exists ix_timesheet_link_dispatch_queued
  on public.timesheet_link_dispatch (requested_at)
  where status = 'queued';

comment on table public.timesheet_link_dispatch is
  'Work queue for targeted timesheet-link sends. Filled by the schedule_assignment '
  'reassignment trigger and by check_missing_timesheet_links(); drained every 5 '
  'minutes by drain_timesheet_link_dispatch(), 25 rows per run.';

-- Operational table, written only by SECURITY DEFINER functions and the trigger.
alter table public.timesheet_link_dispatch enable row level security;

-- ============================================================================
-- raise_link_dispatch_alert() — the "we gave up" alert
-- ============================================================================
-- Same shape as raiseSendFailureAlert in the edge function: one open alert per
-- shift, refreshed in place rather than stacked, self-resolving (see the update at
-- the top of the drain) the moment the caregiver on the board holds a live link.
create or replace function public.raise_link_dispatch_alert(
  p_assignment_id uuid, p_reason text, p_attempts int)
returns void
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_worker text; v_home text; v_date date; v_fac uuid; v_llc text;
begin
  select nullif(trim(coalesce(s.first_name, '') || ' ' || coalesce(s.last_name, '')), ''),
         f.display_name, sa.service_date, f.id, f.llc_id
    into v_worker, v_home, v_date, v_fac, v_llc
    from schedule_assignment sa
    left join staff s    on s.id = sa.staff_id
    left join facility f on f.id = sa.facility_id
   where sa.id = p_assignment_id;

  if v_date is null then return; end if;   -- the shift is gone; nothing to alert on

  insert into system_alert (
    alert_type, alert_domain, severity, notify_roles, context_key,
    title, description, action_url, facility_id, llc_id,
    source_entity_type, source_entity_id, triggered_at, triggered_by_action,
    escalation_status)
  values (
    'link_dispatch_failed', 'workforce', 'critical',
    array['executive_director', 'office_manager', 'home_director'],
    'link_dispatch_failed:' || p_assignment_id::text,
    'Could not issue a timesheet link — ' || coalesce(v_worker, 'unassigned caregiver')
      || ', ' || to_char(v_date, 'FMMon FMDD'),
    coalesce(v_worker, 'The caregiver on this shift')
      || ' has no timesheet link for their ' || to_char(v_date, 'FMMon FMDD')
      || ' shift at ' || coalesce(v_home, 'an unknown home') || '. The link was queued ('
      || p_reason || ') and the automatic send failed ' || p_attempts
      || ' times. Send it by hand from the scheduling board ("Send link now") — '
      || 'this alert closes itself once they hold a live link.',
    '/timesheets', v_fac, v_llc,
    'schedule_assignment', p_assignment_id::text, now(),
    'drain_timesheet_link_dispatch', 'none')
  on conflict (context_key) where resolved_at is null
  do update set description = excluded.description,
                triggered_at = now(), updated_at = now();
end;
$$;

-- ============================================================================
-- drain_timesheet_link_dispatch() — the 5-minute worker
-- ============================================================================
create or replace function public.drain_timesheet_link_dispatch()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  -- Same endpoint and same shared cron token the hourly issue-timesheet-links job
  -- already uses. { cron_token, assignment_id } is the TARGETED path: it names one
  -- shift, it is exhaustive by definition (no catch-up pass), and it is deliberately
  -- NOT fenced by the unattended sweep's ceiling / failed-send guards — a named
  -- send is the recovery mechanism. See decideIssue in _shared/timesheetLinkGuards.ts.
  c_url    constant text := 'https://ntkmjjfjlipdqxkykrtw.supabase.co/functions/v1/issue-timesheet-links';
  c_cap    constant int  := 25;
  v_token  text;
  r        record;
  v_code   int;
  v_content text;
  v_body   jsonb;
  v_reason text;
  v_req    bigint;
  v_resolved   int := 0;
  v_sent       int := 0;
  v_skipped    int := 0;
  v_failed     int := 0;
  v_retried    int := 0;
  v_dispatched int := 0;
  v_waiting    int := 0;
begin
  select decrypted_secret into v_token
    from vault.decrypted_secrets where name = 'timesheet_cron_token';

  -- A missing secret would make every call 401. Say so once per run and stop,
  -- rather than burning three attempts per row and marking real work 'failed'.
  if coalesce(v_token, '') = '' then
    return jsonb_build_object('ok', false,
      'error', 'vault secret "timesheet_cron_token" is missing — see the migration header');
  end if;

  -- ── SELF-RESOLVE ──────────────────────────────────────────────────────────
  -- Same pattern as resolveSendFailureAlert in the edge function: a dispatch
  -- alert closes itself the moment the person on the board actually holds a live
  -- link, however that link came to exist (a later drain, the hourly sweep, or a
  -- human pressing "Send link now"). An alert nobody can close without a database
  -- write becomes an alert everybody learns to ignore.
  update system_alert a
     set resolved_at = now(), resolved_by = 'drain_timesheet_link_dispatch',
         resolved_notes = 'The caregiver on this shift now holds a live timesheet link.',
         updated_at = now()
   where a.alert_type = 'link_dispatch_failed'
     and a.resolved_at is null
     and exists (
       select 1
         from schedule_assignment sa
         join timesheet_link tl on tl.schedule_assignment_id = sa.id
        where sa.id::text = a.source_entity_id
          and tl.staff_id = sa.staff_id
          and tl.facility_id = sa.facility_id
          and tl.status in ('issued', 'used'));
  get diagnostics v_resolved = row_count;

  -- ── PHASE 1: SETTLE what the previous tick dispatched ─────────────────────
  for r in
    select * from timesheet_link_dispatch
     where status = 'queued' and request_id is not null
     order by requested_at
  loop
    v_code := null; v_content := null;
    select resp.status_code, resp.content into v_code, v_content
      from net._http_response resp where resp.id = r.request_id;

    if not found then
      -- Still in flight. pg_net normally answers within seconds, so anything
      -- older than two drains is a lost request, not a slow one — and pg_net
      -- prunes its response table, so waiting for ever means waiting for nothing.
      if r.last_attempt_at > now() - interval '10 minutes' then
        v_waiting := v_waiting + 1;
        continue;
      end if;
      v_content := 'no reply from pg_net within 10 minutes';
      v_code := null;
    end if;

    v_body := null;
    if v_content is not null then
      begin
        v_body := v_content::jsonb;
      exception when others then
        v_body := null;   -- a non-JSON body (a gateway error page) is a failure
      end;
    end if;

    if v_code between 200 and 299 and coalesce(v_body->>'ok', 'false') = 'true' then
      if coalesce((v_body->>'sent')::int, 0) > 0 then
        update timesheet_link_dispatch
           set status = 'sent', request_id = null,
               detail = 'link issued and emailed'
         where id = r.id;
        v_sent := v_sent + 1;
      else
        -- The function looked at the shift and declined. That is an answer, not a
        -- failure: `reason` on a targeted response is the single word the board
        -- prompt shows a scheduler, and results[0].skipped is the same fact when
        -- the run got as far as the per-shift loop.
        v_reason := coalesce(v_body->>'reason',
                             v_body->'results'->0->>'skipped',
                             'not_sent');
        update timesheet_link_dispatch
           set status = 'skipped', request_id = null,
               detail = left(v_reason, 200)
         where id = r.id;
        v_skipped := v_skipped + 1;
      end if;
      continue;
    end if;

    -- Everything else is a transport-level failure: retry until the cap.
    if r.attempts >= 3 then
      update timesheet_link_dispatch
         set status = 'failed', request_id = null,
             detail = left(coalesce('HTTP ' || v_code::text || ' ' || coalesce(v_content, ''),
                                    v_content, 'unknown failure'), 400)
       where id = r.id;
      v_failed := v_failed + 1;
      perform public.raise_link_dispatch_alert(r.schedule_assignment_id, r.reason, r.attempts);
    else
      update timesheet_link_dispatch
         set request_id = null,
             detail = left(coalesce('HTTP ' || v_code::text || ' ' || coalesce(v_content, ''),
                                    v_content, 'unknown failure'), 400)
       where id = r.id;
      v_retried := v_retried + 1;
    end if;
  end loop;

  -- ── PHASE 2: DISPATCH, oldest first, hard cap ─────────────────────────────
  -- The cap is the whole point of the queue. A bulk import that enqueues 400
  -- shifts drains over the following hours instead of firing 400 posts at once,
  -- and nothing is lost: a row not taken this tick is taken the next.
  for r in
    select * from timesheet_link_dispatch
     where status = 'queued' and request_id is null
     order by requested_at
     limit c_cap
  loop
    select net.http_post(
      url := c_url,
      headers := '{"Content-Type":"application/json"}'::jsonb,
      body := jsonb_build_object('cron_token', v_token,
                                 'assignment_id', r.schedule_assignment_id::text),
      timeout_milliseconds := 60000
    ) into v_req;

    update timesheet_link_dispatch
       set attempts = attempts + 1, last_attempt_at = now(), request_id = v_req
     where id = r.id;
    v_dispatched := v_dispatched + 1;
  end loop;

  return jsonb_build_object(
    'ok', true, 'alerts_resolved', v_resolved, 'settled_sent', v_sent,
    'settled_skipped', v_skipped, 'settled_failed', v_failed,
    'retried', v_retried, 'still_waiting', v_waiting, 'dispatched', v_dispatched);
end;
$$;

comment on function public.drain_timesheet_link_dispatch() is
  'Drains timesheet_link_dispatch: settles the previous tick''s pg_net replies, then '
  'dispatches up to 25 targeted issue-timesheet-links calls, oldest first. Idempotent '
  'and safe to run twice — a row with a request_id in flight is never re-dispatched.';

-- ── THE 5-MINUTE DRAIN JOB ──────────────────────────────────────────────────
-- PREREQUISITE: one Vault secret holding the SAME shared token the hourly
-- issue-timesheet-links job already posts (CRON_TOKEN in that function). It is read
-- at fire time, so rotating it takes effect with no reschedule and no key is ever
-- written into cron.job.command:
--
--   select vault.create_secret('<the issue-timesheet-links cron token>', 'timesheet_cron_token');
--
-- If the secret is missing the drain returns { ok:false, error:… } and dispatches
-- nothing — fail-closed, and it starts working the moment the secret is created.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'drain-timesheet-link-dispatch') then
    perform cron.unschedule('drain-timesheet-link-dispatch');
  end if;
  perform cron.schedule(
    'drain-timesheet-link-dispatch',
    '*/5 * * * *',
    $job$ select public.drain_timesheet_link_dispatch(); $job$
  );
end
$$;

notify pgrst, 'reload schema';

-- ── Teardown (the kill switch) ──────────────────────────────────────────────
-- select cron.unschedule('drain-timesheet-link-dispatch');
-- Rows keep accumulating in the queue; nothing else changes.

-- ── Observability ────────────────────────────────────────────────────────────
--   select status, reason, count(*) from timesheet_link_dispatch group by 1,2;
--   select * from timesheet_link_dispatch where status = 'queued' order by requested_at;
--   select * from timesheet_link_dispatch where status = 'failed' order by last_attempt_at desc;
--   select * from system_alert where alert_type = 'link_dispatch_failed' and resolved_at is null;
