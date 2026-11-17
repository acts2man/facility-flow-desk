-- AI Developer: connect the CRM queue to the isolated Codespace worker (scripts/agent/crm-worker.mjs, docs/agent/CRM_WORKER.md).
--
-- What this adds
--   * Worker credential: a random token generated in the owner's browser. Only its SHA-256 is stored (ai_developer_worker_credential,
--     RLS on, no grants). The token is a Codespaces user secret on the worker. It is NOT a service_role key: its only power is the
--     ai_dev_worker_* functions below (claim a job, report events / cost / progress, renew the lease). It cannot approve anything,
--     read any other table, or write any column outside the allowed transition.
--   * Owner decisions as functions bound to what the owner saw:
--       ai_developer_approve_plan(job, task_sha256)     plan_ready -> approved     (sha256 of the exact task the worker will run)
--       ai_developer_approve_publish(job, tree_sha)     review_ready -> publish_approved (the exact verified git tree)
--       ai_developer_cancel(job), ai_developer_retry(job), ai_developer_register_worker(sha256, label), ai_developer_revoke_worker()
--     Each requires the caller to be an ACTIVE platform admin (user_profile.role = 'admin') and, for job actions, the job's requester.
--   * The direct UPDATE (status) grant and its policy from 20261105234500 are removed: browsers change no column directly any more.
--   * Worker heartbeat row (ai_developer_worker_state) so the page can show whether the worker is online.
-- Nothing here runs a model, holds a model key or GitHub credential, schedules anything, merges or deploys.

-- 1. Statuses and columns -------------------------------------------------------------------------------------------------------------
alter table public.ai_developer_job drop constraint if exists ai_developer_job_status_check;
alter table public.ai_developer_job add constraint ai_developer_job_status_check check (status in (
  'queued', 'investigating', 'plan_ready', 'approved', 'implementing', 'verifying', 'review_ready',
  'publish_approved', 'publishing', 'pr_open', 'blocked', 'failed', 'cancelled'
));

alter table public.ai_developer_job
  add column if not exists scoped_task_sha256 text,
  add column if not exists approved_task_sha256 text,
  add column if not exists plan_approved_at timestamptz,
  add column if not exists investigation_source_sha text,
  add column if not exists verified_tree_sha text,
  add column if not exists verification jsonb,
  add column if not exists publish_approved_tree_sha text,
  add column if not exists publish_approved_at timestamptz,
  add column if not exists pr_branch text,
  add column if not exists lease_until timestamptz,
  add column if not exists stage_started_at timestamptz;

alter table public.ai_developer_job
  add constraint ai_developer_job_sha_shapes_check check (
    (scoped_task_sha256 is null or scoped_task_sha256 ~ '^[0-9a-f]{64}$')
    and (approved_task_sha256 is null or approved_task_sha256 ~ '^[0-9a-f]{64}$')
    and (investigation_source_sha is null or investigation_source_sha ~ '^[0-9a-f]{40}$')
    and (verified_tree_sha is null or verified_tree_sha ~ '^[0-9a-f]{40}$')
    and (publish_approved_tree_sha is null or publish_approved_tree_sha ~ '^[0-9a-f]{40}$')
    and (pr_branch is null or pr_branch ~ '^agent/[a-z0-9-]{3,49}$')
    and (draft_pr_url is null or draft_pr_url ~ '^https://github\.com/acts2man/facility-flow-desk/pull/[0-9]{1,7}$')
  ),
  add constraint ai_developer_job_json_size_check check (
    (scoped_task is null or length(scoped_task::text) <= 20000)
    and (investigation is null or length(investigation::text) <= 120000)
    and (verification is null or length(verification::text) <= 20000)
    and (plan_summary is null or length(plan_summary) <= 3000)
    and (error_summary is null or length(error_summary) <= 1500)
  );

-- Browsers no longer write status directly; every decision goes through the functions below.
drop policy if exists "ai_developer_job_owner_approve_plan" on public.ai_developer_job;
revoke update on public.ai_developer_job from authenticated;

-- 2. Worker credential and heartbeat ---------------------------------------------------------------------------------------------------
create table if not exists public.ai_developer_worker_credential (
  id uuid primary key default gen_random_uuid(),
  token_sha256 text not null unique check (token_sha256 ~ '^[0-9a-f]{64}$'),
  label text not null default 'Codespace worker' check (length(label) between 1 and 80),
  created_by uuid references auth.users(id),
  created_at timestamptz not null default now(),
  revoked_at timestamptz
);
alter table public.ai_developer_worker_credential enable row level security;
revoke all on public.ai_developer_worker_credential from public, anon, authenticated;

create table if not exists public.ai_developer_worker_state (
  id smallint primary key default 1 check (id = 1),
  state text not null check (state in ('starting', 'idle', 'working', 'paused', 'stopped')),
  head_sha text check (head_sha is null or head_sha ~ '^[0-9a-f]{40}$'),
  current_job_id uuid,
  message text check (message is null or length(message) <= 500),
  last_seen_at timestamptz not null default now()
);
alter table public.ai_developer_worker_state enable row level security;
revoke all on public.ai_developer_worker_state from public, anon, authenticated;
grant select on public.ai_developer_worker_state to authenticated;

-- 3. Internal helpers (no EXECUTE for clients) ----------------------------------------------------------------------------------------
create or replace function public.ai_developer_is_admin()
returns boolean language sql stable security definer set search_path = public, pg_temp as $$
  select exists (
    select 1 from public.user_profile up
    where up.id = auth.uid() and up.role = 'admin' and coalesce(up.is_active, false)
  );
$$;
revoke all on function public.ai_developer_is_admin() from public, anon, authenticated;

create policy "ai_developer_worker_state_admin_select"
  on public.ai_developer_worker_state for select to authenticated
  using (exists (select 1 from public.user_profile up where up.id = (select auth.uid()) and up.role = 'admin'));

create or replace function public.ai_developer_worker_check(p_token text)
returns void language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if p_token is null or p_token !~ '^[A-Za-z0-9_-]{43,128}$' or not exists (
    select 1 from public.ai_developer_worker_credential c
    where c.revoked_at is null and c.token_sha256 = encode(sha256(convert_to(p_token, 'UTF8')), 'hex')
  ) then
    raise exception 'worker credential refused' using errcode = '42501';
  end if;
end;
$$;
revoke all on function public.ai_developer_worker_check(text) from public, anon, authenticated;

create or replace function public.ai_developer_log(p_job uuid, p_stage text, p_status text, p_message text, p_cost numeric default null)
returns void language sql security definer set search_path = public, pg_temp as $$
  insert into public.ai_developer_event (job_id, stage, status, message, cost_usd)
  values (p_job, left(coalesce(p_stage, 'worker'), 40), left(coalesce(p_status, 'info'), 40), left(coalesce(nullif(btrim(p_message), ''), '(no message)'), 1500), p_cost);
$$;
revoke all on function public.ai_developer_log(uuid, text, text, text, numeric) from public, anon, authenticated;

-- 4. Owner decisions ------------------------------------------------------------------------------------------------------------------
create or replace function public.ai_developer_approve_plan(p_job_id uuid, p_task_sha256 text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator can approve' using errcode = '42501'; end if;
  update public.ai_developer_job
     set status = 'approved', approved_task_sha256 = p_task_sha256, plan_approved_at = now(), updated_at = now()
   where id = p_job_id and requested_by = auth.uid() and status = 'plan_ready'
     and scoped_task is not null and scoped_task_sha256 = p_task_sha256;
  if not found then raise exception 'This plan is no longer waiting for approval, or it changed after you opened it. Reload and review it again.' using errcode = 'P0001'; end if;
  perform public.ai_developer_log(p_job_id, 'approve', 'approved', 'Plan approved by the owner (task ' || left(p_task_sha256, 12) || '). Implementation may start. Nothing will be merged or deployed.');
end;
$$;

create or replace function public.ai_developer_approve_publish(p_job_id uuid, p_tree_sha text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator can approve' using errcode = '42501'; end if;
  update public.ai_developer_job
     set status = 'publish_approved', publish_approved_tree_sha = p_tree_sha, publish_approved_at = now(), updated_at = now()
   where id = p_job_id and requested_by = auth.uid() and status = 'review_ready'
     and verified_tree_sha is not null and verified_tree_sha = p_tree_sha;
  if not found then raise exception 'This change is no longer waiting for approval, or it changed after you opened it. Reload and review it again.' using errcode = 'P0001'; end if;
  perform public.ai_developer_log(p_job_id, 'publish', 'approved', 'Publishing approved by the owner for verified tree ' || left(p_tree_sha, 12) || '. A DRAFT pull request will be opened; nothing is merged or deployed.');
end;
$$;

create or replace function public.ai_developer_cancel(p_job_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator can cancel' using errcode = '42501'; end if;
  update public.ai_developer_job set status = 'cancelled', lease_until = null, updated_at = now()
   where id = p_job_id and requested_by = auth.uid()
     and status in ('queued', 'investigating', 'plan_ready', 'approved', 'implementing', 'verifying', 'review_ready', 'publish_approved', 'blocked');
  if not found then raise exception 'This job cannot be cancelled now (it is publishing or already finished).' using errcode = 'P0001'; end if;
  perform public.ai_developer_log(p_job_id, 'owner', 'cancelled', 'Cancelled by the owner. A running stage stops at the worker''s next check (within about a minute).');
end;
$$;

-- Retry starts again from a fresh investigation on the current main. Spend so far is kept. A job that already pushed a branch is not retried
-- (the branch name is fixed per job and is never overwritten).
create or replace function public.ai_developer_retry(p_job_id uuid)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator can retry' using errcode = '42501'; end if;
  update public.ai_developer_job
     set status = 'queued', scoped_task = null, scoped_task_sha256 = null, approved_task_sha256 = null, plan_approved_at = null,
         investigation = null, plan_summary = null, investigation_source_sha = null, verified_tree_sha = null, verification = null,
         publish_approved_tree_sha = null, publish_approved_at = null, error_summary = null, lease_until = null, stage_started_at = null,
         updated_at = now()
   where id = p_job_id and requested_by = auth.uid() and status in ('failed', 'blocked', 'cancelled') and pr_branch is null and draft_pr_url is null;
  if not found then raise exception 'Only a failed, blocked or cancelled job that never pushed a branch can be retried.' using errcode = 'P0001'; end if;
  perform public.ai_developer_log(p_job_id, 'owner', 'retry', 'Queued again by the owner: a fresh investigation will run on the current main.');
end;
$$;

-- One active worker credential at a time: registering a new one revokes the old. The browser generates the token and sends only its hash.
create or replace function public.ai_developer_register_worker(p_token_sha256 text, p_label text default 'Codespace worker')
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator can connect a worker' using errcode = '42501'; end if;
  if p_token_sha256 is null or p_token_sha256 !~ '^[0-9a-f]{64}$' then raise exception 'invalid token hash' using errcode = '22023'; end if;
  update public.ai_developer_worker_credential set revoked_at = now() where revoked_at is null;
  insert into public.ai_developer_worker_credential (token_sha256, label, created_by)
  values (p_token_sha256, left(coalesce(nullif(btrim(p_label), ''), 'Codespace worker'), 80), auth.uid());
end;
$$;

create or replace function public.ai_developer_revoke_worker()
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator can disconnect a worker' using errcode = '42501'; end if;
  update public.ai_developer_worker_credential set revoked_at = now() where revoked_at is null;
end;
$$;

-- Whether a worker credential exists (never the hash itself).
create or replace function public.ai_developer_worker_connection()
returns table (connected boolean, label text, created_at timestamptz)
language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not public.ai_developer_is_admin() then raise exception 'only an active platform administrator' using errcode = '42501'; end if;
  return query
    select true, c.label, c.created_at from public.ai_developer_worker_credential c where c.revoked_at is null
    union all
    select false, null::text, null::timestamptz
    where not exists (select 1 from public.ai_developer_worker_credential c where c.revoked_at is null)
    limit 1;
end;
$$;

-- 5. Worker functions (token-gated; called with the public anon key + the token) -------------------------------------------------------
create or replace function public.ai_dev_worker_heartbeat(p_token text, p_state text, p_head_sha text default null, p_message text default null, p_job_id uuid default null)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.ai_developer_worker_check(p_token);
  insert into public.ai_developer_worker_state (id, state, head_sha, current_job_id, message, last_seen_at)
  values (1, p_state, p_head_sha, p_job_id, left(p_message, 500), now())
  on conflict (id) do update set state = excluded.state, head_sha = excluded.head_sha, current_job_id = excluded.current_job_id,
    message = excluded.message, last_seen_at = excluded.last_seen_at;
end;
$$;

-- Claims the next job and moves it into its working status with a 15-minute lease (renewed by ai_dev_worker_poll). Jobs whose lease ran
-- out (worker stopped mid-stage) are failed first, so they never stay "running" forever. Publication first, then implementation, then
-- new investigations, oldest first. Only jobs whose requester is still an active admin are handed out.
create or replace function public.ai_dev_worker_claim(p_token text, p_head_sha text)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $$
declare
  j public.ai_developer_job%rowtype;
  v_from text;
  v_to text;
begin
  perform public.ai_developer_worker_check(p_token);
  with stale as (
    update public.ai_developer_job
       set status = 'failed', lease_until = null, updated_at = now(),
           error_summary = 'The worker stopped before finishing this stage (lease expired). Use Retry to start again.'
     where status in ('investigating', 'implementing', 'verifying', 'publishing') and lease_until < now()
     returning id
  )
  insert into public.ai_developer_event (job_id, stage, status, message)
  select id, 'worker', 'failed', 'The worker stopped before finishing this stage (lease expired).' from stale;

  select * into j from public.ai_developer_job x
   where x.status in ('queued', 'approved', 'publish_approved')
     and exists (select 1 from public.user_profile up where up.id = x.requested_by and up.role = 'admin' and coalesce(up.is_active, false))
   order by case x.status when 'publish_approved' then 0 when 'approved' then 1 else 2 end, x.created_at
   limit 1
   for update skip locked;
  if not found then return null; end if;

  v_from := j.status;
  v_to := case v_from when 'queued' then 'investigating' when 'approved' then 'implementing' else 'publishing' end;
  update public.ai_developer_job
     set status = v_to, lease_until = now() + interval '15 minutes', stage_started_at = now(), updated_at = now(),
         source_sha = coalesce(case when p_head_sha ~ '^[0-9a-f]{40}$' then p_head_sha end, source_sha)
   where id = j.id;
  perform public.ai_developer_log(j.id, 'worker', 'claimed', 'Picked up by the worker (' || v_from || ' -> ' || v_to || ').');

  return jsonb_build_object(
    'id', j.id, 'kind', j.kind, 'area', j.area, 'title', j.title, 'description', j.description, 'acceptance', j.acceptance,
    'status', v_to, 'from_status', v_from, 'scoped_task', j.scoped_task, 'scoped_task_sha256', j.scoped_task_sha256,
    'approved_task_sha256', j.approved_task_sha256, 'investigation_source_sha', j.investigation_source_sha,
    'verified_tree_sha', j.verified_tree_sha, 'publish_approved_tree_sha', j.publish_approved_tree_sha, 'cost_usd', j.cost_usd
  );
end;
$$;

-- Returns the job's current status; renews the lease only while it is still in the status the worker expects.
create or replace function public.ai_dev_worker_poll(p_token text, p_job_id uuid, p_expected_status text)
returns text language plpgsql security definer set search_path = public, pg_temp as $$
declare v_status text;
begin
  perform public.ai_developer_worker_check(p_token);
  update public.ai_developer_job set lease_until = now() + interval '15 minutes'
   where id = p_job_id and status = p_expected_status and status in ('investigating', 'implementing', 'verifying', 'publishing');
  select status into v_status from public.ai_developer_job where id = p_job_id;
  return v_status;
end;
$$;

create or replace function public.ai_dev_worker_event(p_token text, p_job_id uuid, p_stage text, p_status text, p_message text)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.ai_developer_worker_check(p_token);
  if not exists (select 1 from public.ai_developer_job where id = p_job_id) then raise exception 'unknown job' using errcode = 'P0002'; end if;
  perform public.ai_developer_log(p_job_id, p_stage, p_status, p_message);
end;
$$;

-- Model spend is recorded even after a cancel (the money was spent). One stage can never add more than 25 USD.
create or replace function public.ai_dev_worker_add_cost(p_token text, p_job_id uuid, p_cost_usd numeric, p_stage text, p_note text default '')
returns void language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public.ai_developer_worker_check(p_token);
  if p_cost_usd is null or p_cost_usd < 0 or p_cost_usd > 25 then raise exception 'cost out of range' using errcode = '22023'; end if;
  update public.ai_developer_job set cost_usd = cost_usd + round(p_cost_usd, 4), updated_at = now() where id = p_job_id;
  if not found then raise exception 'unknown job' using errcode = 'P0002'; end if;
  perform public.ai_developer_log(p_job_id, p_stage, 'cost', 'Model spend for this stage: $' || to_char(round(p_cost_usd, 4), 'FM9990.0000')
    || case when coalesce(btrim(p_note), '') <> '' then ' (' || left(p_note, 200) || ')' else '' end, round(p_cost_usd, 4));
end;
$$;

-- The ONLY way the worker changes a job. Each (from -> to) pair has a fixed list of columns it may set; everything else is ignored.
create or replace function public.ai_dev_worker_transition(p_token text, p_job_id uuid, p_from text, p_to text, p_fields jsonb default '{}'::jsonb)
returns void language plpgsql security definer set search_path = public, pg_temp as $$
declare
  f jsonb := coalesce(p_fields, '{}'::jsonb);
begin
  perform public.ai_developer_worker_check(p_token);
  if jsonb_typeof(f) <> 'object' then raise exception 'fields must be an object' using errcode = '22023'; end if;

  if p_from = 'investigating' and p_to = 'plan_ready' then
    if jsonb_typeof(f->'scoped_task') <> 'object' or coalesce(f->>'scoped_task_sha256', '') !~ '^[0-9a-f]{64}$'
       or jsonb_typeof(f->'investigation') <> 'object' or coalesce(f->>'investigation_source_sha', '') !~ '^[0-9a-f]{40}$' then
      raise exception 'plan_ready needs scoped_task, scoped_task_sha256, investigation and investigation_source_sha' using errcode = '22023';
    end if;
    update public.ai_developer_job set status = 'plan_ready', scoped_task = f->'scoped_task', scoped_task_sha256 = f->>'scoped_task_sha256',
        investigation = f->'investigation', plan_summary = left(f->>'plan_summary', 3000), investigation_source_sha = f->>'investigation_source_sha',
        error_summary = null, lease_until = null, updated_at = now()
     where id = p_job_id and status = 'investigating';
  elsif p_from = 'investigating' and p_to = 'blocked' then
    update public.ai_developer_job set status = 'blocked',
        investigation = case when jsonb_typeof(f->'investigation') = 'object' then f->'investigation' end,
        plan_summary = left(f->>'plan_summary', 3000),
        investigation_source_sha = case when f->>'investigation_source_sha' ~ '^[0-9a-f]{40}$' then f->>'investigation_source_sha' end,
        error_summary = left(f->>'error_summary', 1500), lease_until = null, updated_at = now()
     where id = p_job_id and status = 'investigating';
  elsif p_from = 'implementing' and p_to = 'verifying' then
    update public.ai_developer_job set status = 'verifying', lease_until = now() + interval '15 minutes', updated_at = now()
     where id = p_job_id and status = 'implementing';
  elsif p_from = 'verifying' and p_to = 'review_ready' then
    if coalesce(f->>'verified_tree_sha', '') !~ '^[0-9a-f]{40}$' or jsonb_typeof(f->'verification') <> 'object' then
      raise exception 'review_ready needs verified_tree_sha and verification' using errcode = '22023';
    end if;
    update public.ai_developer_job set status = 'review_ready', verified_tree_sha = f->>'verified_tree_sha', verification = f->'verification',
        lease_until = null, updated_at = now()
     where id = p_job_id and status = 'verifying';
  elsif p_from = 'publishing' and p_to = 'pr_open' then
    if coalesce(f->>'draft_pr_url', '') !~ '^https://github\.com/acts2man/facility-flow-desk/pull/[0-9]{1,7}$'
       or coalesce(f->>'pr_branch', '') !~ '^agent/[a-z0-9-]{3,49}$' then
      raise exception 'pr_open needs a pull request URL in this repository and the agent branch' using errcode = '22023';
    end if;
    update public.ai_developer_job set status = 'pr_open', draft_pr_url = f->>'draft_pr_url', pr_branch = f->>'pr_branch', lease_until = null, updated_at = now()
     where id = p_job_id and status = 'publishing' and publish_approved_tree_sha is not null and publish_approved_tree_sha = verified_tree_sha;
  elsif p_from in ('investigating', 'implementing', 'verifying', 'publishing') and p_to = 'failed' then
    update public.ai_developer_job set status = 'failed', error_summary = left(coalesce(nullif(btrim(f->>'error_summary'), ''), 'The worker reported a failure.'), 1500),
        pr_branch = case when p_from = 'publishing' and f->>'pr_branch' ~ '^agent/[a-z0-9-]{3,49}$' then f->>'pr_branch' else pr_branch end,
        lease_until = null, updated_at = now()
     where id = p_job_id and status = p_from;
  else
    raise exception 'transition % -> % is not allowed for the worker', p_from, p_to using errcode = '22023';
  end if;
  if not found then raise exception 'job is not in status % (it may have been cancelled)', p_from using errcode = 'P0001'; end if;
end;
$$;

-- 6. Grants ---------------------------------------------------------------------------------------------------------------------------
revoke all on function public.ai_developer_approve_plan(uuid, text) from public, anon;
revoke all on function public.ai_developer_approve_publish(uuid, text) from public, anon;
revoke all on function public.ai_developer_cancel(uuid) from public, anon;
revoke all on function public.ai_developer_retry(uuid) from public, anon;
revoke all on function public.ai_developer_register_worker(text, text) from public, anon;
revoke all on function public.ai_developer_revoke_worker() from public, anon;
revoke all on function public.ai_developer_worker_connection() from public, anon;
grant execute on function public.ai_developer_approve_plan(uuid, text) to authenticated;
grant execute on function public.ai_developer_approve_publish(uuid, text) to authenticated;
grant execute on function public.ai_developer_cancel(uuid) to authenticated;
grant execute on function public.ai_developer_retry(uuid) to authenticated;
grant execute on function public.ai_developer_register_worker(text, text) to authenticated;
grant execute on function public.ai_developer_revoke_worker() to authenticated;
grant execute on function public.ai_developer_worker_connection() to authenticated;

-- Worker functions: reachable with the public anon key, refused without a registered token.
revoke all on function public.ai_dev_worker_heartbeat(text, text, text, text, uuid) from public;
revoke all on function public.ai_dev_worker_claim(text, text) from public;
revoke all on function public.ai_dev_worker_poll(text, uuid, text) from public;
revoke all on function public.ai_dev_worker_event(text, uuid, text, text, text) from public;
revoke all on function public.ai_dev_worker_add_cost(text, uuid, numeric, text, text) from public;
revoke all on function public.ai_dev_worker_transition(text, uuid, text, text, jsonb) from public;
grant execute on function public.ai_dev_worker_heartbeat(text, text, text, text, uuid) to anon, authenticated;
grant execute on function public.ai_dev_worker_claim(text, text) to anon, authenticated;
grant execute on function public.ai_dev_worker_poll(text, uuid, text) to anon, authenticated;
grant execute on function public.ai_dev_worker_event(text, uuid, text, text, text) to anon, authenticated;
grant execute on function public.ai_dev_worker_add_cost(text, uuid, numeric, text, text) to anon, authenticated;
grant execute on function public.ai_dev_worker_transition(text, uuid, text, text, jsonb) to anon, authenticated;
