-- The AI Developer supervisor is independent of the browser. It reconciles
-- GitHub events, but NEVER re-runs an uncertain Claude Code session or grants
-- implementation/merge permission.
create table if not exists public.ai_developer_supervisor_check (
  link_id uuid primary key references public.ai_developer_github_link(id) on delete cascade,
  last_claimed_at timestamptz,
  last_checked_at timestamptz,
  outcome text not null default 'never_checked'
    check (outcome in ('never_checked','no_change','reconciled','github_error','database_error')),
  consecutive_errors integer not null default 0 check (consecutive_errors between 0 and 100000),
  updated_at timestamptz not null default now()
);
alter table public.ai_developer_supervisor_check enable row level security;
revoke all on public.ai_developer_supervisor_check from public, anon, authenticated;
grant select, insert, update on public.ai_developer_supervisor_check to service_role;

create or replace function public.ai_dev_supervisor_candidates(p_limit integer default 5)
returns jsonb language plpgsql stable security definer
set search_path = public, pg_temp as $fn$
begin
  return coalesce((
    select jsonb_agg(to_jsonb(s) order by s.last_claimed_at nulls first)
    from (
      select l.id as link_id, l.thread_id, l.issue_number,
             l.status, l.kind, o.last_claimed_at
      from public.ai_developer_github_link l
      left join public.ai_developer_supervisor_check o on o.link_id = l.id
      where l.issue_number is not null
        and l.status in ('sent','accepted','investigating','in_progress','pr_ready')
        and (o.last_claimed_at is null or o.last_claimed_at < now() - interval '4 minutes')
      order by o.last_claimed_at nulls first, l.created_at asc
      limit least(5,greatest(0,coalesce(p_limit,5)))
    ) s
  ), '[]'::jsonb);
end $fn$;
revoke all on function public.ai_dev_supervisor_candidates(integer) from public,anon,authenticated;
grant execute on function public.ai_dev_supervisor_candidates(integer) to service_role;

-- Atomic 4-minute claim lease. Concurrent invocations cannot both check the
-- same assignment, but crash recovery remains automatic after lease expiry.
create or replace function public.ai_dev_supervisor_claim(p_link_id uuid)
returns boolean language plpgsql volatile security definer
set search_path = public, pg_temp as $fn$
declare v_rows integer;
begin
  if not exists (
    select 1 from public.ai_developer_github_link
    where id = p_link_id and issue_number is not null
      and status in ('sent','accepted','investigating','in_progress','pr_ready')
  ) then return false; end if;
  insert into public.ai_developer_supervisor_check(link_id,last_claimed_at)
  values(p_link_id,now())
  on conflict (link_id) do update
    set last_claimed_at = excluded.last_claimed_at, updated_at=now()
    where public.ai_developer_supervisor_check.last_claimed_at is null
       or public.ai_developer_supervisor_check.last_claimed_at < now()-interval '4 minutes';
  get diagnostics v_rows = row_count;
  return v_rows = 1;
end $fn$;
revoke all on function public.ai_dev_supervisor_claim(uuid) from public,anon,authenticated;
grant execute on function public.ai_dev_supervisor_claim(uuid) to service_role;

create or replace function public.ai_dev_supervisor_finish(p_link_id uuid,p_outcome text)
returns void language plpgsql volatile security definer
set search_path = public, pg_temp as $fn$
begin
  if p_outcome not in ('no_change','reconciled','github_error','database_error') then
    raise exception 'unknown supervisor outcome' using errcode='22023';
  end if;
  update public.ai_developer_supervisor_check
    set last_checked_at=now(),outcome=p_outcome,
        consecutive_errors=case when p_outcome in ('github_error','database_error')
          then least(100000,consecutive_errors+1) else 0 end,
        updated_at=now()
    where link_id=p_link_id;
  if not found then raise exception 'claim missing' using errcode='22023'; end if;
end $fn$;
revoke all on function public.ai_dev_supervisor_finish(uuid,text) from public,anon,authenticated;
grant execute on function public.ai_dev_supervisor_finish(uuid,text) to service_role;

create or replace function public.ai_developer_supervisor_overview()
returns jsonb language plpgsql stable security definer
set search_path=public,pg_temp as $fn$
begin
  if not public.ai_developer_is_admin() then
    raise exception 'only active platform administrators' using errcode='42501';
  end if;
  return coalesce((
    select jsonb_agg(jsonb_build_object(
      'link_id',o.link_id,
      'last_claimed_at',o.last_claimed_at,
      'last_checked_at',o.last_checked_at,
      'outcome',o.outcome,
      'consecutive_errors',o.consecutive_errors
    ) order by o.updated_at desc)
    from public.ai_developer_supervisor_check o
    join public.ai_developer_github_link l on l.id=o.link_id
    join public.ai_developer_thread t on t.id=l.thread_id
    where t.ticket_id is not null
      and (t.source='ticket_auto' or t.created_by=auth.uid())
  ),'[]'::jsonb);
end $fn$;
revoke all on function public.ai_developer_supervisor_overview() from public,anon;
grant execute on function public.ai_developer_supervisor_overview() to authenticated;
