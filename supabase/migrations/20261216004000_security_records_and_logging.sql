-- Security records and security logging (Anthem RISC / BAA technical gaps).
--
-- WHY. Read on live 2026-12-15:
--   * The Security pages /security-incidents, /access-reviews and /hipaa (BAA + risk assessment tabs) read the
--     entities SecurityIncident, AccessReview, BusinessAssociateAgreement and RiskAssessment. None of the four tables
--     existed, so every list was empty and every save threw "not yet migrated": the CRM had no place to record a
--     security incident, an access review, a BAA or a risk assessment.
--   * Nothing wrote public.security_alert (no function references it). There was no automatic detection at all.
--   * Changes to who can sign in and what they can reach (user_profile role / is_admin / is_active / departments /
--     tab_access / mfa_required, functional_assignment, user_facility_access) carried no audit trigger, so a role
--     change or a new login left no record.
--   * Opening a resident's record wrote nothing. The only PHI access rows in audit_log were face sheets.
--   * activity_log (the Security Ops feed) had one policy, FOR ALL true/true: any signed-in login could edit or
--     delete security history.
--   * There was no way to list, on demand, who holds elevated access, whether they use two-step sign-in, and which
--     database roles bypass row security.
--
-- WHAT THIS ADDS. Nothing here sends anything outside the CRM. An incident marked "must be reported to a partner"
-- gets a due time and in-app reminders; a PERSON sends the report and records when it was sent.
--   1. Four tables behind the existing pages, locked to the security seats (can_read_security_logs():
--      it_department / app_manager / executive_director, or a platform admin with no functional role). No delete.
--   2. Incident report clock: external_report_required + external_report_window_hours (default 24, editable per
--      incident) -> external_report_due_at. security_incident_clock_sweep() raises "logged", "due soon" (6 hours
--      left) and "overdue" alerts to the security seats; recording external_reported_at or closing the incident
--      resolves them. Cron 'security-incident-clock' every 15 minutes.
--   3. Account / access change log: one audit_log row (event_category 'security') per change to the access columns of
--      user_profile, functional_assignment and user_facility_access. PIN hashes are never copied. A PIN lockout also
--      raises a security_alert.
--   4. record_resident_record_view(resident, surface): one audit_log row (event_category 'access', action
--      'record_viewed') when a resident record is opened, at most one per person + resident + screen every 15 minutes.
--   5. activity_log becomes append-only (two restrictive policies; reading and adding are unchanged).
--   6. security_access_report(): every login with its roles, two-step status, ban and last sign-in, plus the database
--      roles that bypass row security. Security seats only.
--
-- Touches no billing, payroll or resident table. Rollback: supabase/rollbacks/20261216004000_rollback_security_records_and_logging.sql

-- ---------------------------------------------------------------------------------------------------------------
-- 0. Who receives security alerts: the active logins that pass can_read_security_logs() today.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.security_alert_recipients()
returns table (user_id uuid)
language sql
stable
security definer
set search_path = public, pg_temp
as $$
  select distinct up.id
    from public.user_profile up
    left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
   where up.is_active
     and (
           public.normalize_role(fa.assigned_role) in ('it_department', 'app_manager', 'executive_director')
        or (fa.assigned_role is null and up.role = 'admin')
     );
$$;
revoke all on function public.security_alert_recipients() from public, anon, authenticated;

-- Raise one in-app alert per security seat. Idempotent on context_key while open. Generic title only: system_alert is
-- readable by every signed-in login, so no incident detail goes in it (the detail lives in security_incident).
create or replace function public.security_notify_seats(p_kind text, p_ref text, p_title text, p_url text,
                                                        p_severity text default 'warning')
returns integer
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_n integer := 0;
  r record;
begin
  for r in select user_id from public.security_alert_recipients() loop
    if not exists (select 1 from public.system_alert sa
                    where sa.context_key = 'security:' || p_kind || ':' || p_ref || ':' || r.user_id
                      and sa.resolved_at is null) then
      insert into public.system_alert (alert_type, alert_domain, severity, assigned_to_user_id, triggered_at,
                                       triggered_by_action, context_key, title, description, action_url,
                                       source_entity_type, source_entity_id, promotable)
      values ('security_' || p_kind, 'security', p_severity, r.user_id::text, now(),
              'security_notify_seats', 'security:' || p_kind || ':' || p_ref || ':' || r.user_id,
              p_title, 'Open the Security pages for the details.', p_url,
              'security', p_ref, false);
      v_n := v_n + 1;
    end if;
  end loop;
  return v_n;
end;
$$;
revoke all on function public.security_notify_seats(text, text, text, text, text) from public, anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------
-- 1. The four security record tables.
-- ---------------------------------------------------------------------------------------------------------------
create table if not exists public.security_incident (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(btrim(title)) > 0),
  severity text not null default 'medium' check (severity in ('critical', 'high', 'medium', 'low')),
  category text not null default 'other' check (category in ('unauthorized_access', 'data_breach', 'malware',
    'phishing', 'policy_violation', 'lost_device', 'insider_threat', 'vendor_breach', 'other')),
  status text not null default 'open' check (status in ('open', 'investigating', 'resolved', 'closed')),
  description text not null check (length(btrim(description)) > 0),
  date_detected date not null,
  date_resolved date,
  detected_at timestamptz not null default now(),
  assigned_to_email text,
  affected_resource_type text,
  affected_resource_id text,
  ip_address text,
  location text,
  phi_involved boolean not null default false,
  breach_notification_required boolean not null default false,
  external_report_required boolean not null default false,
  external_report_window_hours integer not null default 24 check (external_report_window_hours between 1 and 2160),
  external_report_due_at timestamptz,
  external_reported_at timestamptz,
  external_reported_by uuid,
  external_report_reference text,
  notes text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.access_review (
  id uuid primary key default gen_random_uuid(),
  review_quarter integer not null check (review_quarter between 1 and 4),
  review_year integer not null check (review_year between 2000 and 2100),
  start_date date not null,
  completed_date date,
  reviewer_name text not null,
  reviewer_email text not null,
  scope text not null,
  status text not null default 'planned' check (status in ('planned', 'in_progress', 'completed', 'overdue')),
  users_reviewed_count integer not null default 0 check (users_reviewed_count >= 0),
  accounts_revoked_count integer not null default 0 check (accounts_revoked_count >= 0),
  accounts_modified_count integer not null default 0 check (accounts_modified_count >= 0),
  accounts_extended_count integer not null default 0 check (accounts_extended_count >= 0),
  findings text,
  recommendations text,
  next_review_due date,
  attestation_signed boolean not null default false,
  document_url text,
  notes text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.business_associate_agreement (
  id uuid primary key default gen_random_uuid(),
  vendor_name text not null check (length(btrim(vendor_name)) > 0),
  vendor_type text not null default 'other' check (vendor_type in ('cloud_hosting', 'email', 'sms_messaging',
    'payment_processing', 'backup', 'analytics', 'it_support', 'accounting_software', 'crm_platform', 'other')),
  agreement_signed_date date,
  effective_date date,
  expiry_date date,
  status text not null default 'current' check (status in ('current', 'expiring_soon', 'expired', 'not_signed',
    'pending_review')),
  contact_name text,
  contact_email text,
  contact_phone text,
  document_url text,
  scope_description text,
  phi_access boolean not null default true,
  data_categories jsonb not null default '[]'::jsonb check (jsonb_typeof(data_categories) = 'array'),
  notes text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.risk_assessment (
  id uuid primary key default gen_random_uuid(),
  assessment_date date not null,
  completed_date date,
  assessor_name text not null,
  assessor_type text not null default 'internal' check (assessor_type in ('internal', 'external_consultant',
    'auditor', 'self_assessment')),
  scope text not null,
  overall_risk_level text not null default 'moderate' check (overall_risk_level in ('low', 'moderate', 'high',
    'critical')),
  findings text,
  recommendations text,
  remediation_status text not null default 'not_started' check (remediation_status in ('not_started',
    'in_progress', 'completed')),
  next_assessment_due date,
  status text not null default 'completed' check (status in ('planned', 'in_progress', 'completed', 'overdue')),
  document_url text,
  notes text,
  created_by uuid,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Lock: row security on, nothing for anon / PUBLIC, no TRUNCATE / REFERENCES / TRIGGER / DELETE for signed-in logins.
-- Read, add and edit: the security seats only. Records are kept: there is no delete policy and no delete grant.
do $$
declare
  t text;
begin
  foreach t in array array['security_incident', 'access_review', 'business_associate_agreement', 'risk_assessment'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from public, anon', t);
    execute format('revoke truncate, references, trigger, delete on table public.%I from authenticated', t);
    execute format('grant select, insert, update on table public.%I to authenticated', t);
    execute format('create policy %I on public.%I for select to authenticated using ((select public.can_read_security_logs()))',
                   t || '_select_security_seat', t);
    execute format('create policy %I on public.%I for insert to authenticated with check ((select public.can_read_security_logs()))',
                   t || '_insert_security_seat', t);
    execute format('create policy %I on public.%I for update to authenticated using ((select public.can_read_security_logs())) with check ((select public.can_read_security_logs()))',
                   t || '_update_security_seat', t);
  end loop;
end
$$;
alter table public.security_incident enable row level security;
alter table public.access_review enable row level security;
alter table public.business_associate_agreement enable row level security;
alter table public.risk_assessment enable row level security;
revoke all on table public.security_incident from anon;
revoke all on table public.access_review from anon;
revoke all on table public.business_associate_agreement from anon;
revoke all on table public.risk_assessment from anon;
revoke truncate, references, trigger on table public.security_incident from authenticated;
revoke truncate, references, trigger on table public.access_review from authenticated;
revoke truncate, references, trigger on table public.business_associate_agreement from authenticated;
revoke truncate, references, trigger on table public.risk_assessment from authenticated;

-- Stamps: who created it and when cannot be edited; updated_at is the server's clock.
create or replace function public.security_record_stamp()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if tg_op = 'INSERT' then
    new.created_by := public.effective_actor_uuid(auth.uid());
    new.created_at := now();
  else
    new.id := old.id;
    new.created_by := old.created_by;
    new.created_at := old.created_at;
  end if;
  new.updated_at := now();
  return new;
end;
$$;
revoke all on function public.security_record_stamp() from public, anon, authenticated;

create trigger trg_security_incident_stamp before insert or update on public.security_incident
  for each row execute function public.security_record_stamp();
create trigger trg_access_review_stamp before insert or update on public.access_review
  for each row execute function public.security_record_stamp();
create trigger trg_business_associate_agreement_stamp before insert or update on public.business_associate_agreement
  for each row execute function public.security_record_stamp();
create trigger trg_risk_assessment_stamp before insert or update on public.risk_assessment
  for each row execute function public.security_record_stamp();

-- ---------------------------------------------------------------------------------------------------------------
-- 2. Incident report clock.
-- ---------------------------------------------------------------------------------------------------------------
-- Due time is computed by the server from when the incident was detected and the window on that incident. Once set
-- it only moves when the detected time or the window changes, never by a direct edit. Who recorded the report is the
-- signed-in person, never a client value.
create or replace function public.security_incident_clock_fields()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if new.external_report_required then
    new.external_report_due_at := new.detected_at + make_interval(hours => new.external_report_window_hours);
  else
    new.external_report_due_at := null;
  end if;
  if new.external_reported_at is null then
    new.external_reported_by := null;
  elsif tg_op = 'INSERT' or old.external_reported_at is null
        or new.external_reported_at is distinct from old.external_reported_at then
    new.external_reported_by := public.effective_actor_uuid(auth.uid());
  else
    new.external_reported_by := old.external_reported_by;
  end if;
  return new;
end;
$$;
revoke all on function public.security_incident_clock_fields() from public, anon, authenticated;

create trigger trg_security_incident_clock_fields before insert or update on public.security_incident
  for each row execute function public.security_incident_clock_fields();

-- The sweep. Writes security_alert (security seats only) and one generic system_alert per seat. Sends nothing.
create or replace function public.security_incident_clock_sweep(p_dry_run boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  r record;
  v_stage text;
  v_due_soon integer := 0;
  v_overdue integer := 0;
  v_resolved integer := 0;
  v_seat_alerts integer := 0;
begin
  if auth.uid() is not null and not (select public.can_read_security_logs()) then
    raise exception 'Only the security seats can run the incident clock.' using errcode = '42501';
  end if;

  for r in
    select i.id, i.external_report_due_at, i.severity
      from public.security_incident i
     where i.external_report_required
       and i.external_reported_at is null
       and i.status in ('open', 'investigating')
       and i.external_report_due_at is not null
       and now() >= i.external_report_due_at - interval '6 hours'
  loop
    v_stage := case when now() >= r.external_report_due_at then 'overdue' else 'due_soon' end;
    if v_stage = 'overdue' then v_overdue := v_overdue + 1; else v_due_soon := v_due_soon + 1; end if;
    if not p_dry_run then
      if not exists (select 1 from public.security_alert sa
                      where sa.alert_type = 'incident_report_' || v_stage
                        and sa.related_resource_type = 'security_incident'
                        and sa.related_resource_id = r.id::text) then
        insert into public.security_alert (severity, status, alert_type, title, detail, action_label, triggered_by,
                                           related_resource_type, related_resource_id)
        values (case when v_stage = 'overdue' then 'critical' else 'high' end, 'open', 'incident_report_' || v_stage,
                case when v_stage = 'overdue' then 'Incident report to partner is OVERDUE'
                     else 'Incident report to partner due within 6 hours' end,
                'Due ' || to_char(r.external_report_due_at at time zone 'America/Los_Angeles', 'Mon DD, YYYY HH12:MI AM')
                  || ' Pacific. A person sends the report and records the time on the incident.',
                'Open incident', 'security_incident_clock_sweep', 'security_incident', r.id::text);
      end if;
      v_seat_alerts := v_seat_alerts + public.security_notify_seats(
        'incident_' || v_stage, r.id::text,
        case when v_stage = 'overdue' then 'A security incident report is overdue'
             else 'A security incident report is due within 6 hours' end,
        '/security-incidents', case when v_stage = 'overdue' then 'critical' else 'warning' end);
    end if;
  end loop;

  -- Close the reminders of incidents that were reported, closed, or no longer need a report.
  if not p_dry_run then
    with done as (
      select i.id::text as id from public.security_incident i
       where i.external_reported_at is not null or i.status in ('resolved', 'closed') or not i.external_report_required
    ), sa as (
      update public.system_alert s
         set resolved_at = now(), resolved_by = 'security_incident_clock_sweep',
             resolved_notes = 'Incident reported, closed, or no longer reportable.'
        from done
       where s.alert_domain = 'security' and s.source_entity_type = 'security' and s.source_entity_id = done.id
         and s.resolved_at is null
         and s.alert_type in ('security_incident_logged', 'security_incident_due_soon', 'security_incident_overdue')
      returning 1
    )
    select count(*) into v_resolved from sa;
    update public.security_alert a
       set status = 'resolved', resolved_at = now(), resolved_by_email = 'system',
           resolution_notes = coalesce(a.resolution_notes, 'Incident reported, closed, or no longer reportable.')
      from public.security_incident i
     where a.related_resource_type = 'security_incident' and a.related_resource_id = i.id::text
       and a.alert_type in ('incident_report_due_soon', 'incident_report_overdue')
       and a.status in ('open', 'acknowledged', 'investigating')
       and (i.external_reported_at is not null or i.status in ('resolved', 'closed') or not i.external_report_required);
  end if;

  return jsonb_build_object('dry_run', p_dry_run, 'due_soon', v_due_soon, 'overdue', v_overdue,
                            'seat_alerts_raised', v_seat_alerts, 'seat_alerts_resolved', v_resolved);
end;
$$;
revoke all on function public.security_incident_clock_sweep(boolean) from public, anon;
grant execute on function public.security_incident_clock_sweep(boolean) to authenticated, service_role;

-- A new incident tells the security seats at once (generic in-app alert, no detail).
create or replace function public.security_incident_logged_notify()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  begin
    perform public.security_notify_seats('incident_logged', new.id::text, 'A security incident was logged',
                                         '/security-incidents',
                                         case when new.severity in ('critical', 'high') then 'critical' else 'warning' end);
  exception when others then
    raise warning 'security_incident_logged_notify failed: % (%)', sqlerrm, sqlstate;
  end;
  return new;
end;
$$;
revoke all on function public.security_incident_logged_notify() from public, anon, authenticated;

create trigger trg_security_incident_logged_notify after insert on public.security_incident
  for each row execute function public.security_incident_logged_notify();

-- Every 15 minutes. Runs as postgres with no login (auth.uid() is null), so the seat check passes through.
do $$
begin
  if exists (select 1 from cron.job where jobname = 'security-incident-clock') then
    perform cron.unschedule('security-incident-clock');
  end if;
  perform cron.schedule('security-incident-clock', '3,18,33,48 * * * *',
                        'select public.security_incident_clock_sweep(false)');
end
$$;

-- ---------------------------------------------------------------------------------------------------------------
-- 3. Account and access change log (audit_log, event_category 'security').
-- ---------------------------------------------------------------------------------------------------------------
-- Only access columns are copied. ssn_pin_hash / ssn_pin_attempts are never read into the log.
create or replace function public.audit_account_security_event()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_cols text[];
  v_old jsonb := case when tg_op in ('UPDATE', 'DELETE') then to_jsonb(old) end;
  v_new jsonb := case when tg_op in ('INSERT', 'UPDATE') then to_jsonb(new) end;
  v_changes jsonb;
  v_actor uuid := public.effective_actor_uuid(auth.uid());
  v_actor_email text;
  v_actor_name text;
  v_headers jsonb;
  v_subject text;
begin
  begin
    v_cols := case tg_table_name
      when 'user_profile' then array['email', 'role', 'is_admin', 'is_active', 'approval_status', 'departments',
                                     'department', 'tab_access', 'mfa_required', 'inbox_email']
      when 'functional_assignment' then array['user_email', 'assigned_role', 'additional_roles', 'care_home_id']
      when 'user_facility_access' then array['user_id', 'user_email', 'facility_id']
    end;

    if tg_op = 'UPDATE' then
      select jsonb_object_agg(c, jsonb_build_object('old', v_old -> c, 'new', v_new -> c))
        into v_changes
        from unnest(v_cols) c
       where (v_old -> c) is distinct from (v_new -> c);
      -- Read the lock column from the jsonb copies: PL/pgSQL evaluates the whole IF condition, so naming
      -- new.ssn_pin_locked_until directly fails on functional_assignment / user_facility_access rows.
      if tg_table_name = 'user_profile'
         and coalesce((v_new ->> 'ssn_pin_locked_until')::timestamptz > now(), false)
         and coalesce((v_old ->> 'ssn_pin_locked_until')::timestamptz <= now(), true) then
        v_changes := coalesce(v_changes, '{}'::jsonb)
                     || jsonb_build_object('pin_locked_until', v_new -> 'ssn_pin_locked_until');
        insert into public.security_alert (severity, status, alert_type, title, detail, triggered_by,
                                           related_user_email, related_resource_type, related_resource_id)
        values ('high', 'open', 'pin_lockout', 'Sensitive-data PIN locked after failed attempts',
                'The login was locked out of SSNs and PIN-locked documents for repeated wrong PINs.',
                'audit_account_security_event', v_new ->> 'email', 'user_profile', v_new ->> 'id');
      end if;
      if v_changes is null then
        return new;
      end if;
    else
      select jsonb_object_agg(c, coalesce(v_new, v_old) -> c) into v_changes from unnest(v_cols) c;
    end if;

    v_subject := coalesce(v_new, v_old) ->> 'id';
    if v_actor is not null then
      select up.email, coalesce(nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''), up.email)
        into v_actor_email, v_actor_name
        from public.user_profile up where up.id = v_actor;
    end if;
    v_headers := nullif(current_setting('request.headers', true), '')::jsonb;

    insert into public.audit_log (occurred_at, actor_id, actor_email, actor_name, source, event_category, action,
                                  entity_type, entity_id, field_changes, ip_address, user_agent, notes)
    values (now(), v_actor, v_actor_email, coalesce(v_actor_name, case when v_actor is null then 'System / Automation' end),
            case when v_actor is null then 'automation' else 'user' end, 'security',
            case tg_op when 'INSERT' then 'access_granted' when 'DELETE' then 'access_removed' else 'access_changed' end,
            tg_table_name, v_subject, v_changes,
            nullif(btrim(split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1)), ''),
            v_headers ->> 'user-agent',
            'Sign-in / access change');
  exception when others then
    raise warning 'audit_account_security_event failed for % (%): % (%)', tg_table_name, tg_op, sqlerrm, sqlstate;
  end;
  return coalesce(new, old);
end;
$$;
revoke all on function public.audit_account_security_event() from public, anon, authenticated;

create trigger trg_user_profile_security_audit after insert or update or delete on public.user_profile
  for each row execute function public.audit_account_security_event();
create trigger trg_functional_assignment_security_audit after insert or update or delete on public.functional_assignment
  for each row execute function public.audit_account_security_event();
create trigger trg_user_facility_access_security_audit after insert or update or delete on public.user_facility_access
  for each row execute function public.audit_account_security_event();

-- ---------------------------------------------------------------------------------------------------------------
-- 4. Resident record views (audit_log, event_category 'access').
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.record_resident_record_view(p_resident_id uuid, p_surface text default 'resident_detail')
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_actor uuid := auth.uid();
  v_surface text := left(regexp_replace(coalesce(nullif(btrim(p_surface), ''), 'resident_detail'), '[^a-z0-9_]', '', 'g'), 40);
  v_email text;
  v_name text;
  v_headers jsonb := nullif(current_setting('request.headers', true), '')::jsonb;
begin
  if v_actor is null then
    raise exception 'Sign in first.' using errcode = '42501';
  end if;
  if p_resident_id is null or not exists (select 1 from public.resident r where r.id = p_resident_id) then
    return jsonb_build_object('ok', false, 'error', 'Unknown resident.');
  end if;
  -- Throttle: one row per person + resident + screen every 15 minutes.
  perform pg_advisory_xact_lock(hashtextextended(v_actor::text || p_resident_id::text || v_surface, 0));
  if exists (select 1 from public.audit_log a
              where a.event_category = 'access' and a.action = 'record_viewed'
                and a.actor_id = v_actor and a.resident_id = p_resident_id::text
                and a.notes = 'Resident record opened (' || v_surface || ')'
                and a.occurred_at > now() - interval '15 minutes') then
    return jsonb_build_object('ok', true, 'logged', false);
  end if;
  select up.email, coalesce(nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''), up.email)
    into v_email, v_name from public.user_profile up where up.id = v_actor;
  insert into public.audit_log (occurred_at, actor_id, actor_email, actor_name, source, event_category, action,
                                entity_type, entity_id, resident_id, ip_address, user_agent, notes)
  values (now(), v_actor, v_email, coalesce(v_name, 'Unknown User'), 'user', 'access', 'record_viewed',
          'resident', p_resident_id::text, p_resident_id::text,
          nullif(btrim(split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1)), ''),
          v_headers ->> 'user-agent', 'Resident record opened (' || v_surface || ')');
  return jsonb_build_object('ok', true, 'logged', true);
end;
$$;
revoke all on function public.record_resident_record_view(uuid, text) from public, anon;
grant execute on function public.record_resident_record_view(uuid, text) to authenticated;

create index if not exists audit_log_access_view_idx
  on public.audit_log (actor_id, resident_id, occurred_at desc)
  where event_category = 'access';

-- ---------------------------------------------------------------------------------------------------------------
-- 5. activity_log is append-only. Reading and adding stay exactly as they were (activity_log_all).
-- ---------------------------------------------------------------------------------------------------------------
create policy activity_log_no_update on public.activity_log as restrictive for update to authenticated, anon
  using (false) with check (false);
create policy activity_log_no_delete on public.activity_log as restrictive for delete to authenticated, anon
  using (false);
revoke truncate on table public.activity_log from authenticated, anon;

-- ---------------------------------------------------------------------------------------------------------------
-- 6. Access report for reviews.
-- ---------------------------------------------------------------------------------------------------------------
create or replace function public.security_access_report()
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_logins jsonb;
  v_db jsonb;
begin
  if not (select public.can_read_security_logs()) then
    raise exception 'Only the security seats can see the access report.' using errcode = '42501';
  end if;

  select coalesce(jsonb_agg(x order by x ->> 'elevated' desc, x ->> 'email'), '[]'::jsonb) into v_logins
    from (
      select jsonb_build_object(
               'user_id', up.id,
               'email', up.email,
               'name', nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
               'is_active', up.is_active,
               'platform_role', up.role,
               'is_admin', coalesce(up.is_admin, false),
               'functional_role', public.normalize_role(fa.assigned_role),
               'additional_roles', coalesce(fa.additional_roles, '[]'::jsonb),
               'tab_access', coalesce(up.tab_access, '[]'::jsonb),
               'mfa_required', up.mfa_required,
               'two_step_enrolled', exists (select 1 from auth.mfa_factors f
                                             where f.user_id = up.id and f.status::text = 'verified'),
               'banned_until', au.banned_until,
               'last_sign_in_at', au.last_sign_in_at,
               'created_at', up.created_at,
               'elevated', (up.role = 'admin' or coalesce(up.is_admin, false)
                            or public.normalize_role(fa.assigned_role) in ('app_manager', 'executive_director',
                               'office_manager', 'it_department', 'accounting_manager'))
             ) as x
        from public.user_profile up
        left join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
        left join auth.users au on au.id = up.id
    ) s;

  select coalesce(jsonb_agg(jsonb_build_object('role', r.rolname, 'superuser', r.rolsuper,
                                               'bypasses_row_security', r.rolbypassrls, 'can_login', r.rolcanlogin)
                            order by r.rolname), '[]'::jsonb)
    into v_db
    from pg_roles r
   where (r.rolsuper or r.rolbypassrls) and r.rolname not like 'pg\_%';

  return jsonb_build_object('generated_at', now(), 'logins', v_logins, 'database_roles', v_db);
end;
$$;
revoke all on function public.security_access_report() from public, anon;
grant execute on function public.security_access_report() to authenticated;

notify pgrst, 'reload schema';
