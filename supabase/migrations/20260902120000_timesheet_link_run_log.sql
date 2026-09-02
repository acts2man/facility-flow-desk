-- ============================================================================
-- timesheet_link_run — a durable record of what the timesheet-link issuer did
-- ============================================================================
-- WHY THIS EXISTS
-- Until now the ONLY record of an issue-timesheet-links run was the JSON body of
-- its HTTP response. The hourly caller is pg_cron via net.http_post, and pg_net
-- prunes net._http_response on a rolling window — measured on this database on
-- 2026-09-01 it held 6 hours and 338 rows. So the answer to "what did the 21:00
-- sweep decide about this shift?" is gone before anyone thinks to ask.
--
-- That is not a theoretical cost. On 2026-09-01 six shifts were deliberately
-- freed of their live links at ~20:00 PT; the hourly cron ran at 21:00, 22:00 and
-- 23:00 and issued nothing for any of them, and there was no way to see WHY —
-- which of the sweep's dozen gates each shift fell out of — because nothing
-- durable had been written. This table is that record.
--
-- ONE ROW PER INVOCATION. The columns are the same counters the function already
-- returns in its response body; `results` is the full per-shift array, so a skip
-- reason ('link_exists', 'send_previously_failed', 'period_closed', 'no_email',
-- 'catch_up_cap_reached', …) survives for as long as the retention window allows.
--
-- ⚠️ THE HTTP RESPONSE SHAPE IS UNCHANGED. The frontend reads that body; this
-- table is written alongside it, never instead of it, and the write is wrapped so
-- that a logging failure can never fail a run or lose a send.
--
-- ⚠️ ROWS ONLY APPEAR ONCE THE EDGE FUNCTION IS DEPLOYED. The build live in
-- production on 2026-09-01 (version 53, updated 2026-08-03) predates this work and
-- writes nothing here. An empty table after the migration is applied means the
-- function has not been redeployed yet — which is itself the single most useful
-- fact this table can tell you.
-- ============================================================================

create table if not exists public.timesheet_link_run (
  id                              uuid primary key default gen_random_uuid(),
  -- When the handler began and finished. Wall-clock duration is finished_at -
  -- started_at; a run that took minutes is itself a finding (Resend pacing, a
  -- large catch-up batch, a slow per-shift lookup).
  started_at                      timestamptz not null,
  finished_at                     timestamptz not null default now(),
  -- Which of the four ways in produced this run. 'cron' is the unattended hourly
  -- sweep — the only mode that runs PASS 2 and the only one the guards fence.
  mode                            text not null,
  ok                              boolean not null default false,

  -- ── what the run looked at ────────────────────────────────────────────────
  considered                      integer,
  catch_up_considered             integer,
  catch_up_candidates             integer,
  catch_up_pruned_existing_link   integer,
  catch_up_back_dated_considered  integer,
  catch_up_back_dated_sent        integer,
  catch_up_sent                   integer,
  catch_up_cap_reached            integer,
  -- Non-null means the bulk prune could not answer "does this shift already hold
  -- a live link?" and the run silently fell back to the OLD `now` floor for that
  -- tick — i.e. every back-dated shift was dropped. This column is the whole
  -- reason a failed prune stops being invisible.
  catch_up_prune_failed           text,
  catch_up_floor                  timestamptz,
  -- 'open_period_start' (the widened floor did apply) or 'now' (no open pay
  -- period was found, so the sweep could not see a single back-dated shift).
  catch_up_floor_source           text,

  -- ── what the run did ──────────────────────────────────────────────────────
  sent                            integer,
  skipped                         integer,
  send_failures                   integer,
  ceiling_hits                    integer,

  -- The per-shift results array, verbatim. Every skip carries its reason.
  results                         jsonb,
  -- Set on the early error returns (a failed shift query, a failed catch-up
  -- query) where the run produced no counters at all.
  error                           text,

  created_at                      timestamptz not null default now()
);

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'timesheet_link_run_mode_chk') then
    alter table public.timesheet_link_run
      add constraint timesheet_link_run_mode_chk
      check (mode in ('cron', 'targeted', 'only_shift_ids', 'reissue_rejected'));
  end if;
end
$$;

-- Newest-first is the only access pattern: "what happened in the last few runs".
create index if not exists ix_timesheet_link_run_started
  on public.timesheet_link_run (started_at desc);

-- The catch-up questions are always asked of cron runs only, and almost always of
-- recent ones. Partial so the index stays small next to the 5-minute traffic.
create index if not exists ix_timesheet_link_run_cron
  on public.timesheet_link_run (started_at desc)
  where mode = 'cron';

comment on table public.timesheet_link_run is
  'One row per issue-timesheet-links invocation. Written by the edge function in a '
  'try/catch so logging can never fail a run. Retention: 90 days, pruned nightly by '
  'prune_timesheet_link_runs().';

-- Operational table: written by the service role (the edge function) and read by
-- an operator with SQL. No anon/authenticated access, so RLS on with no policy —
-- the same posture as invoice_delivery_log.
alter table public.timesheet_link_run enable row level security;

-- ── RETENTION ───────────────────────────────────────────────────────────────
-- Hourly cron + 5-minute dispatch drains + every targeted send is on the order of
-- a few hundred rows a day. 90 days is long enough to answer "did this happen last
-- pay period too?" and short enough that the table never needs thinking about.
create or replace function public.prune_timesheet_link_runs()
returns jsonb
language plpgsql
security definer
set search_path to 'public'
as $$
declare v_deleted int;
begin
  delete from timesheet_link_run where started_at < now() - interval '90 days';
  get diagnostics v_deleted = row_count;
  return jsonb_build_object('ok', true, 'deleted', v_deleted);
end;
$$;

comment on function public.prune_timesheet_link_runs() is
  'Deletes timesheet_link_run rows older than 90 days. Idempotent and safe to run twice.';

-- ── NIGHTLY PRUNE JOB ───────────────────────────────────────────────────────
-- Idempotent install: unschedule any prior job of this name first, so re-running
-- this migration never leaves two prunes racing. Deleting nothing is the normal
-- outcome, so a double run is harmless either way.
create extension if not exists pg_cron;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'prune-timesheet-link-runs') then
    perform cron.unschedule('prune-timesheet-link-runs');
  end if;
  -- 16:10 UTC = 09:10 PT (08:10 PST) — after the existing daily check_* jobs at
  -- 15:20/15:25/15:35 UTC, so a night's alerts are raised before anything is pruned.
  perform cron.schedule(
    'prune-timesheet-link-runs',
    '10 16 * * *',
    $job$ select public.prune_timesheet_link_runs(); $job$
  );
end
$$;

notify pgrst, 'reload schema';

-- ── Observability ────────────────────────────────────────────────────────────
-- The last day of unattended sweeps, and what each one saw:
--   select started_at, ok, considered, catch_up_candidates,
--          catch_up_pruned_existing_link, catch_up_back_dated_considered,
--          catch_up_back_dated_sent, catch_up_floor_source, catch_up_prune_failed,
--          sent, skipped, send_failures, ceiling_hits
--     from timesheet_link_run
--    where mode = 'cron' and started_at > now() - interval '1 day'
--    order by started_at desc;
--
-- Why one particular shift was not issued a link, across every run that saw it:
--   select r.started_at, e.value
--     from timesheet_link_run r, lateral jsonb_array_elements(r.results) e
--    where e.value->>'shift' = '<assignment uuid>'
--    order by r.started_at desc;
--
-- Runs where the bulk prune failed and the floor silently fell back to `now`
-- (every back-dated shift was invisible for that tick):
--   select started_at, catch_up_prune_failed, catch_up_candidates
--     from timesheet_link_run
--    where catch_up_prune_failed is not null order by started_at desc;
