-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
create table if not exists public.timesheet_link_run (
  id                              uuid primary key default gen_random_uuid(),
  started_at                      timestamptz not null,
  finished_at                     timestamptz not null default now(),
  mode                            text not null,
  ok                              boolean not null default false,
  considered                      integer,
  catch_up_considered             integer,
  catch_up_candidates             integer,
  catch_up_pruned_existing_link   integer,
  catch_up_back_dated_considered  integer,
  catch_up_back_dated_sent        integer,
  catch_up_sent                   integer,
  catch_up_cap_reached            integer,
  catch_up_prune_failed           text,
  catch_up_floor                  timestamptz,
  catch_up_floor_source           text,
  sent                            integer,
  skipped                         integer,
  send_failures                   integer,
  ceiling_hits                    integer,
  results                         jsonb,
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

create index if not exists ix_timesheet_link_run_started
  on public.timesheet_link_run (started_at desc);

create index if not exists ix_timesheet_link_run_cron
  on public.timesheet_link_run (started_at desc)
  where mode = 'cron';

comment on table public.timesheet_link_run is
  'One row per issue-timesheet-links invocation. Written by the edge function in a try/catch so logging can never fail a run. Retention: 90 days, pruned nightly by prune_timesheet_link_runs().';

alter table public.timesheet_link_run enable row level security;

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

create extension if not exists pg_cron;

do $$
begin
  if exists (select 1 from cron.job where jobname = 'prune-timesheet-link-runs') then
    perform cron.unschedule('prune-timesheet-link-runs');
  end if;
  perform cron.schedule(
    'prune-timesheet-link-runs',
    '10 16 * * *',
    $job$ select public.prune_timesheet_link_runs(); $job$
  );
end
$$;

notify pgrst, 'reload schema';
