-- Phase 1 universal audit trail — table, recorder, read gate, append-only guard, resident trigger.
-- Applied live 2026-07-04 via SQL editor; committed here for source control.
-- Append-only + RLS-restricted (read: executive_director, app_manager, it_department, compliance_manager).

-- 1) Table -------------------------------------------------------------------
create table if not exists public.audit_log (
  id             uuid primary key default gen_random_uuid(),
  occurred_at    timestamptz not null default now(),
  actor_id       uuid,
  actor_email    text,
  actor_name     text,
  source         text not null default 'user',
  event_category text not null default 'mutation',
  action         text not null,
  entity_type    text,
  entity_id      text,
  resident_id    text,
  field_changes  jsonb,
  ip_address     text,
  user_agent     text,
  notes          text
);

-- 2) Indexes -----------------------------------------------------------------
-- (the primary-key index audit_log_pkey is created implicitly by the primary key)
create index if not exists idx_audit_log_actor ON public.audit_log USING btree (actor_id);
create index if not exists idx_audit_log_category ON public.audit_log USING btree (event_category);
create index if not exists idx_audit_log_entity ON public.audit_log USING btree (entity_type, entity_id);
create index if not exists idx_audit_log_occurred_at ON public.audit_log USING btree (occurred_at DESC);
create index if not exists idx_audit_log_resident ON public.audit_log USING btree (resident_id);

-- 3) Enable RLS --------------------------------------------------------------
alter table public.audit_log enable row level security;

-- 4) Grants ------------------------------------------------------------------
revoke all on public.audit_log from anon, authenticated;
grant select on public.audit_log to authenticated;

-- 5) Read-gate function ------------------------------------------------------
CREATE OR REPLACE FUNCTION public._can_read_audit_log()
 RETURNS boolean
 LANGUAGE sql
 STABLE
AS $function$
  select exists (
    select 1 from user_profile up
    left join functional_assignment fa on fa.user_email = up.email
    where up.id = auth.uid()
      and (up.role = 'admin'
           or normalize_role(fa.assigned_role) in
              ('executive_director','app_manager','it_department','compliance_manager'))
  );
$function$;

-- 6) Read policy -------------------------------------------------------------
drop policy if exists audit_log_read_restricted on public.audit_log;
create policy audit_log_read_restricted on public.audit_log
  for select to authenticated
  using (public._can_read_audit_log());

-- 7) Recorder function -------------------------------------------------------
CREATE OR REPLACE FUNCTION public.record_audit_event()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  v_actor_id    uuid := auth.uid();
  v_headers     jsonb := nullif(current_setting('request.headers', true), '')::jsonb;
  v_claims      jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  v_ip          text;
  v_ua          text := v_headers ->> 'user-agent';
  v_actor_email text;
  v_actor_name  text;
  v_source      text;
  v_action      text;
  v_old         jsonb;
  v_new         jsonb;
  v_changes     jsonb;
  v_entity_id   text;
  v_resident_id text;
begin
  v_ip := nullif(trim(split_part(coalesce(v_headers ->> 'x-forwarded-for',''), ',', 1)), '');

  if v_actor_id is not null then
    select up.email,
           coalesce(
             nullif(trim(coalesce(up.first_name,'') || ' ' || coalesce(up.last_name,'')), ''),
             nullif(trim(up.display_name), ''),
             'Unknown User (' || left(up.id::text, 8) || ')'
           )
      into v_actor_email, v_actor_name
      from user_profile up
     where up.id = v_actor_id;
    v_source := 'user';
    v_actor_email := coalesce(v_actor_email, v_claims ->> 'email');
    v_actor_name  := coalesce(v_actor_name,  v_claims ->> 'email', 'Unknown User');
  else
    v_source := 'automation';
    v_actor_name := 'System / Automation';
  end if;

  if TG_OP = 'INSERT' then
    v_action := 'insert';
    v_new := to_jsonb(NEW);
    v_changes := v_new;
  elsif TG_OP = 'UPDATE' then
    v_action := 'update';
    v_old := to_jsonb(OLD);
    v_new := to_jsonb(NEW);
    select jsonb_object_agg(col, jsonb_build_object('old', v_old -> col, 'new', v_new -> col))
      into v_changes
      from jsonb_object_keys(v_new) as t(col)
     where (v_old -> col) is distinct from (v_new -> col)
       and col <> 'updated_at';
  else
    v_action := 'delete';
    v_old := to_jsonb(OLD);
    v_changes := v_old;
  end if;

  v_entity_id := coalesce(v_new ->> 'id', v_old ->> 'id');
  if TG_TABLE_NAME = 'resident' then
    v_resident_id := v_entity_id;
  else
    v_resident_id := coalesce(v_new ->> 'resident_id', v_old ->> 'resident_id');
  end if;

  insert into public.audit_log (
    occurred_at, actor_id, actor_email, actor_name, source,
    event_category, action, entity_type, entity_id, resident_id,
    field_changes, ip_address, user_agent
  ) values (
    now(), v_actor_id, v_actor_email, v_actor_name, v_source,
    'mutation', v_action, TG_TABLE_NAME, v_entity_id, v_resident_id,
    v_changes, v_ip, v_ua
  );

  if TG_OP = 'DELETE' then return OLD; end if;
  return NEW;
end;
$function$;

-- 8) Append-only guard function ----------------------------------------------
CREATE OR REPLACE FUNCTION public.audit_log_block_mutation()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
begin
  raise exception 'audit_log is append-only: % is not permitted', TG_OP
    using errcode = 'insufficient_privilege';
end;
$function$;

-- 9) Append-only guard trigger -----------------------------------------------
drop trigger if exists trg_audit_log_no_update_delete on public.audit_log;
CREATE TRIGGER trg_audit_log_no_update_delete BEFORE DELETE OR UPDATE ON public.audit_log FOR EACH ROW EXECUTE FUNCTION audit_log_block_mutation();

-- 10) Recorder trigger on resident (ONLY resident in this file) ---------------
drop trigger if exists trg_audit_resident on public.resident;
CREATE TRIGGER trg_audit_resident AFTER INSERT OR DELETE OR UPDATE ON public.resident FOR EACH ROW EXECUTE FUNCTION record_audit_event();
