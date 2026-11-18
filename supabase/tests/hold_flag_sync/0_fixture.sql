-- LOCAL-ONLY fixture for hold_flag_sync tests (throwaway cluster, never live).
-- Table shapes = only the columns the sync / triggers touch; function bodies
-- sync_resident_billing_flags (pre-migration), sync_payment_plan_billing_flag and
-- record_audit_event are copied from live (read 2026-11-17).
do $$ begin if not exists (select 1 from pg_roles where rolname='anon') then create role anon; end if; if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if; end $$;
create extension if not exists pgcrypto;

create table resident (
  id uuid primary key default gen_random_uuid(),
  first_name text, last_name text, status text default 'active',
  is_soft_deleted boolean default false, income_setup_status text);
create table billing_profile (
  id uuid primary key default gen_random_uuid(),
  resident_id uuid references resident(id) on delete cascade,
  is_soft_deleted boolean default false, billing_active boolean default true,
  billing_contact_email text, billing_contact_name text, payer_name text,
  rate_exception boolean default false);
create table resident_autopay (
  id uuid primary key default gen_random_uuid(),
  resident_id uuid references resident(id) on delete cascade,
  method_kind text, status text);
create table billing_flag (
  id uuid primary key default gen_random_uuid(),
  name text not null, group_key text not null default 'custom',
  is_derived boolean not null default false, derived_rule_key text,
  is_active boolean not null default true);
create table resident_billing_flag (
  id uuid primary key default gen_random_uuid(),
  resident_id uuid not null references resident(id) on delete cascade,
  billing_flag_id uuid not null references billing_flag(id),
  billing_flag_name text, group_key text, source text not null default 'manual',
  billing_profile_id uuid, note text, created_by text,
  created_at timestamptz default now(), updated_at timestamptz default now(),
  dismissed_at timestamptz, dismissed_by text, dismissed_reason text);
-- live: unique index resident_billing_flag_uq (one row per resident + flag, dismissed or not)
create unique index resident_billing_flag_uq on resident_billing_flag (resident_id, billing_flag_id);
create table resident_hold_event (
  id uuid primary key default gen_random_uuid(),
  resident_id uuid not null references resident(id) on delete cascade,
  hold_start timestamptz not null default now(), hold_end timestamptz,
  hold_reason text, status text not null default 'active',
  created_at timestamptz default now(), updated_at timestamptz default now());
create table collection_payment_plan (
  id uuid primary key default gen_random_uuid(),
  collection_case_id uuid not null default gen_random_uuid(),
  resident_id uuid, status text not null default 'active');
create table user_profile (id uuid primary key, email text, first_name text, last_name text, display_name text);
create table audit_log (
  id bigserial primary key, occurred_at timestamptz, actor_id uuid, actor_email text,
  actor_name text, source text, event_category text, action text, entity_type text,
  entity_id text, resident_id text, field_changes jsonb, ip_address text, user_agent text);

create function effective_actor_uuid(p_uid uuid default null) returns uuid
  language sql stable as $$ select null::uuid $$;   -- system actor in tests

insert into billing_flag (name, group_key, is_derived, derived_rule_key) values
 ('Autopay ACH','payment_method',true,'autopay_ach'),('Autopay CC','payment_method',true,'autopay_cc'),
 ('CEPS','who_pays',true,'ceps'),('Charity / Subsidy','watch',true,'charity'),
 ('CEPS Pending','income_status',true,'income_ceps_pending'),('Income Established','income_status',true,'income_established'),
 ('Income In Process','income_status',true,'income_in_process'),('No Income Yet','income_status',true,'income_none'),
 ('Resident Out of Facility','watch',true,'out_of_facility'),('Payment Plan','watch',true,'payment_plan'),
 ('Rate Exception','watch',true,'rate_exception'),('Needs Chasing','watch',false,null);

-- live: record_audit_event()
CREATE OR REPLACE FUNCTION public.record_audit_event()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
declare
  v_actor_id    uuid := public.effective_actor_uuid();
  v_headers     jsonb := nullif(current_setting('request.headers', true), '')::jsonb;
  v_claims      jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  v_ip          text;
  v_ua          text := v_headers ->> 'user-agent';
  v_actor_email text; v_actor_name  text; v_source text; v_action text;
  v_old jsonb; v_new jsonb; v_changes jsonb; v_entity_id text; v_resident_id text;
begin
  begin
    v_ip := nullif(trim(split_part(coalesce(v_headers ->> 'x-forwarded-for',''), ',', 1)), '');
    if v_actor_id is not null then
      select up.email, coalesce(nullif(trim(coalesce(up.first_name,'') || ' ' || coalesce(up.last_name,'')), ''),
               nullif(trim(up.display_name), ''), 'Unknown User (' || left(up.id::text, 8) || ')')
        into v_actor_email, v_actor_name from user_profile up where up.id = v_actor_id;
      v_source := 'user';
      v_actor_email := coalesce(v_actor_email, v_claims ->> 'email');
      v_actor_name  := coalesce(v_actor_name,  v_claims ->> 'email', 'Unknown User');
    else
      v_source := 'automation'; v_actor_name := 'System / Automation';
    end if;
    if TG_OP = 'INSERT' then v_action := 'insert'; v_new := to_jsonb(NEW); v_changes := v_new;
    elsif TG_OP = 'UPDATE' then
      v_action := 'update'; v_old := to_jsonb(OLD); v_new := to_jsonb(NEW);
      select jsonb_object_agg(col, jsonb_build_object('old', v_old -> col, 'new', v_new -> col))
        into v_changes from jsonb_object_keys(v_new) as t(col)
       where (v_old -> col) is distinct from (v_new -> col) and col <> 'updated_at';
    else v_action := 'delete'; v_old := to_jsonb(OLD); v_changes := v_old; end if;
    v_entity_id := coalesce(v_new ->> 'id', v_old ->> 'id');
    if TG_TABLE_NAME = 'resident' then v_resident_id := v_entity_id;
    else v_resident_id := coalesce(v_new ->> 'resident_id', v_old ->> 'resident_id'); end if;
    insert into public.audit_log (occurred_at, actor_id, actor_email, actor_name, source,
      event_category, action, entity_type, entity_id, resident_id, field_changes, ip_address, user_agent)
    values (now(), v_actor_id, v_actor_email, v_actor_name, v_source,
      'mutation', v_action, TG_TABLE_NAME, v_entity_id, v_resident_id, v_changes, v_ip, v_ua);
  exception when others then
    raise warning 'record_audit_event failed for %.% (op=%): % (SQLSTATE %)',
      TG_TABLE_SCHEMA, TG_TABLE_NAME, TG_OP, sqlerrm, sqlstate;
  end;
  if TG_OP = 'DELETE' then return OLD; end if;
  return NEW;
end;
$function$;

-- live: sync_payment_plan_billing_flag() + its trigger
CREATE OR REPLACE FUNCTION public.sync_payment_plan_billing_flag()
 RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
declare v_flag record; v_resident uuid; v_still_active boolean;
begin
  select * into v_flag from billing_flag where name = 'Payment Plan' limit 1;
  if not found then return coalesce(new, old); end if;
  v_resident := coalesce(new.resident_id, old.resident_id);
  if v_resident is null then return coalesce(new, old); end if;
  select exists (select 1 from collection_payment_plan
                  where resident_id = v_resident and status = 'active') into v_still_active;
  if v_still_active then
    insert into resident_billing_flag
      (resident_id, billing_flag_id, billing_flag_name, group_key, source, note, created_by)
    select v_resident, v_flag.id, v_flag.name, v_flag.group_key, 'derived',
           'Active payment arrangement on file.', 'system'
    where not exists (select 1 from resident_billing_flag
                       where resident_id = v_resident and billing_flag_id = v_flag.id);
  else
    delete from resident_billing_flag
     where resident_id = v_resident and billing_flag_id = v_flag.id and source = 'derived';
  end if;
  return coalesce(new, old);
end $function$;
create trigger trg_payment_plan_flag after insert or delete or update on collection_payment_plan
  for each row execute function sync_payment_plan_billing_flag();

-- live: sync_resident_billing_flags() BEFORE this PR's migration
CREATE OR REPLACE FUNCTION public.sync_resident_billing_flags(p_resident_id uuid DEFAULT NULL::uuid)
 RETURNS integer LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'public'
AS $function$
DECLARE v_count integer;
BEGIN
  CREATE TEMP TABLE _want (resident_id uuid, rule_key text) ON COMMIT DROP;
  INSERT INTO _want SELECT DISTINCT bp.resident_id, 'ceps' FROM billing_profile bp
   WHERE coalesce(bp.is_soft_deleted,false)=false AND bp.billing_active
     AND (bp.billing_contact_email ILIKE '%cepsonline.org%' OR bp.billing_contact_name ILIKE '%CEPS%')
     AND (p_resident_id IS NULL OR bp.resident_id = p_resident_id);
  INSERT INTO _want SELECT DISTINCT bp.resident_id, 'charity' FROM billing_profile bp
   WHERE coalesce(bp.is_soft_deleted,false)=false AND bp.billing_active
     AND bp.payer_name = 'Charity (Subsidy)'
     AND (p_resident_id IS NULL OR bp.resident_id = p_resident_id);
  INSERT INTO _want SELECT DISTINCT h.resident_id, 'out_of_facility' FROM resident_hold_event h
   WHERE h.status = 'active' AND (p_resident_id IS NULL OR h.resident_id = p_resident_id);
  INSERT INTO _want SELECT DISTINCT bp.resident_id, 'rate_exception' FROM billing_profile bp
   WHERE coalesce(bp.is_soft_deleted,false)=false AND bp.billing_active AND bp.rate_exception
     AND (p_resident_id IS NULL OR bp.resident_id = p_resident_id);
  INSERT INTO _want SELECT DISTINCT a.resident_id,
         CASE WHEN a.method_kind ILIKE '%ach%' OR a.method_kind ILIKE '%bank%'
              THEN 'autopay_ach' ELSE 'autopay_cc' END
    FROM resident_autopay a WHERE a.status = 'active'
     AND (p_resident_id IS NULL OR a.resident_id = p_resident_id);
  INSERT INTO _want SELECT r.id,
    CASE
      WHEN r.income_setup_status IN ('approved','established') THEN 'income_established'
      WHEN r.income_setup_status = 'submitted_to_payee' THEN 'income_ceps_pending'
      WHEN r.income_setup_status IN ('packet_in_progress','needs_ssi_application',
                                     'ssi_applied','ssi_approved','payee_service_needed')
           THEN 'income_in_process'
      WHEN COALESCE(r.income_setup_status,'') NOT IN ('no_income','na')
           AND EXISTS (SELECT 1 FROM billing_profile b WHERE b.resident_id = r.id AND b.billing_active
                          AND coalesce(b.is_soft_deleted,false)=false AND b.payer_name = 'Charity (Subsidy)')
           THEN 'income_none'
    END
  FROM resident r WHERE coalesce(r.is_soft_deleted,false)=false
    AND (p_resident_id IS NULL OR r.id = p_resident_id);
  DELETE FROM _want WHERE rule_key IS NULL;
  DELETE FROM resident_billing_flag rbf USING billing_flag bf
   WHERE rbf.billing_flag_id = bf.id AND rbf.source = 'derived'
     AND (p_resident_id IS NULL OR rbf.resident_id = p_resident_id)
     AND NOT EXISTS (SELECT 1 FROM _want w WHERE w.resident_id = rbf.resident_id AND w.rule_key = bf.derived_rule_key);
  INSERT INTO resident_billing_flag (resident_id, billing_flag_id, billing_flag_name, group_key, source, created_by)
  SELECT DISTINCT w.resident_id, bf.id, bf.name, bf.group_key, 'derived', 'system'
    FROM _want w JOIN billing_flag bf ON bf.derived_rule_key = w.rule_key AND bf.is_active
   WHERE NOT EXISTS (SELECT 1 FROM resident_billing_flag x
                      WHERE x.resident_id = w.resident_id AND x.billing_flag_id = bf.id);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  RETURN v_count;
END $function$;
