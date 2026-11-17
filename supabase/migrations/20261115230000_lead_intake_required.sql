-- Lead form build 1: required Source and Primary Payer, Care First source,
-- outside-company fee rules, and an audit row for source / payer / fee / advisor.
--
-- What this does
--   1. lead.payer_not_known (boolean NOT NULL default false): "we do not know
--      the primary payer yet". CHECK lead_payer_not_known_excludes_payer_check
--      keeps it false whenever payer_alias_id is set.
--   2. lead_source_check is replaced by a strict SUPERSET of itself (adds only
--      'Care First'). Every value it allowed before is still allowed, so the
--      legacy values on existing leads (referral, website, agency, Family,
--      Caseworker) stay valid and can be saved unchanged.
--   3. BEFORE INSERT trigger lead_intake_required(): a NEW lead must have
--        * a Source, one of the ten the form offers (a legacy value is refused
--          on a new lead);
--        * a Primary Payer (payer_alias_id) OR payer_not_known = true;
--        * a fee state that matches its source: an outside-company source
--          requires using_agent = true; a no-fee source requires using_agent
--          false and no fee fields.
--      INSERT only. No UPDATE is checked, so no existing lead is ever refused
--      or rewritten; the 48 rows present when this was written are untouched
--      (ADD COLUMN with a constant default stores nothing per row).
--   4. AFTER INSERT/UPDATE trigger lead_intake_audit(): ONE audit_log row per
--      statement when source, source_other, payer_alias_id, payer_not_known,
--      using_agent, agent_payment_type, agent_payment_amount or assigned_agent
--      changes (field_changes carries old/new for each changed field). Modeled
--      on lead_tentative_hold_audit: the actor comes from
--      public.effective_actor_uuid(), and any failure raises a WARNING and
--      never blocks the save.
--
-- What this does NOT do: no payout calculation or table, no UPDATE of any
-- existing row, no change to billing, assessments or the activation wizard.
-- agent_payment_* / using_agent stay INTENTIONAL GROUNDWORK for a later build;
-- nothing is paid or calculated from them, and no "paid at move-in" rule is
-- stored anywhere.
--
-- The Source list, its order and the no-fee / outside-company split are
-- mirrored in src/lib/leadCardFields.js; src/lib/__tests__/leadIntakeRequired.test.js
-- fails if the two drift.

alter table public.lead
  add column if not exists payer_not_known boolean not null default false;

alter table public.lead drop constraint if exists lead_payer_not_known_excludes_payer_check;
alter table public.lead add constraint lead_payer_not_known_excludes_payer_check
  check (not payer_not_known or payer_alias_id is null);

-- Source: superset of the previous list (adds 'Care First' only).
alter table public.lead drop constraint if exists lead_source_check;
alter table public.lead add constraint lead_source_check check (
  source is null or source = any (array[
    'referral', 'website', 'agency', 'walk_in', 'APFM', 'Caring.com',
    'Caseworker', 'Family', 'Self', 'other',
    'MasterCare', 'Pearl''s Placements', 'All About Seniors',
    'My Heart for Seniors (Judith)',
    'Care First'
  ])
);

-- ── Required Source / Payer on INSERT, fee state derived from the source ───────
create or replace function public.lead_intake_required()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $fn$
declare
  v_no_fee  constant text[] := array['MasterCare', 'Self', 'walk_in'];
  v_outside constant text[] := array['Pearl''s Placements', 'All About Seniors', 'My Heart for Seniors (Judith)', 'APFM', 'Caring.com', 'Care First', 'other'];
begin
  if NEW.source is null or btrim(NEW.source) = '' then
    raise exception 'A new lead needs a Source.'
      using errcode = 'check_violation', hint = 'lead_source_required';
  end if;
  if not (NEW.source = any (v_no_fee) or NEW.source = any (v_outside)) then
    raise exception 'Source "%" cannot be chosen on a new lead.', NEW.source
      using errcode = 'check_violation', hint = 'lead_source_not_allowed';
  end if;

  if NEW.source = any (v_outside) then
    if not NEW.using_agent then
      raise exception 'An outside-company source (%) means using an outside company; using_agent must be true.', NEW.source
        using errcode = 'check_violation', hint = 'lead_outside_requires_agent';
    end if;
  elsif NEW.using_agent or NEW.agent_payment_type is not null or NEW.agent_payment_amount is not null then
    raise exception 'A no-fee source (%) cannot carry outside-company fee fields.', NEW.source
      using errcode = 'check_violation', hint = 'lead_no_fee_source';
  end if;

  if NEW.payer_alias_id is null and not coalesce(NEW.payer_not_known, false) then
    raise exception 'A new lead needs a Primary Payer, or "Not known yet".'
      using errcode = 'check_violation', hint = 'lead_payer_required';
  end if;

  return NEW;
end;
$fn$;

revoke all on function public.lead_intake_required() from public, anon;

drop trigger if exists trg_lead_intake_required on public.lead;
create trigger trg_lead_intake_required
  before insert on public.lead
  for each row execute function public.lead_intake_required();

-- ── One audit row per statement ───────────────────────────────────────────────
create or replace function public.lead_intake_audit()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_actor_id    uuid := public.effective_actor_uuid();
  v_headers     jsonb := nullif(current_setting('request.headers', true), '')::jsonb;
  v_claims      jsonb := nullif(current_setting('request.jwt.claims', true), '')::jsonb;
  v_actor_email text;
  v_actor_name  text;
  v_source      text;
  v_changes     jsonb := jsonb_build_object();
  v_names       text[] := array[]::text[];
  v_old         jsonb;
  v_new         jsonb := to_jsonb(NEW);
  v_f           text;
  v_fields      constant text[] := array['source', 'source_other', 'payer_alias_id', 'payer_not_known',
    'using_agent', 'agent_payment_type', 'agent_payment_amount', 'assigned_agent'];
begin
  begin
    v_old := case when TG_OP = 'UPDATE' then to_jsonb(OLD) else '{}'::jsonb end;

    foreach v_f in array v_fields loop
      if TG_OP = 'INSERT' then
        -- A new lead: record every field that has a value (false is the default).
        if v_new -> v_f is not null and v_new -> v_f <> 'null'::jsonb
           and v_new -> v_f <> 'false'::jsonb then
          v_changes := v_changes || jsonb_build_object(v_f, jsonb_build_object('old', null, 'new', v_new -> v_f));
          v_names := v_names || v_f;
        end if;
      elsif (v_old -> v_f) is distinct from (v_new -> v_f) then
        v_changes := v_changes || jsonb_build_object(v_f, jsonb_build_object('old', v_old -> v_f, 'new', v_new -> v_f));
        v_names := v_names || v_f;
      end if;
    end loop;

    if array_length(v_names, 1) is null then
      return NEW;
    end if;

    if v_actor_id is not null then
      select up.email,
             coalesce(
               nullif(btrim(coalesce(up.first_name, '') || ' ' || coalesce(up.last_name, '')), ''),
               nullif(btrim(up.display_name), ''),
               'Unknown User (' || left(up.id::text, 8) || ')'
             )
        into v_actor_email, v_actor_name
        from public.user_profile up
       where up.id = v_actor_id;
      v_source := 'user';
      v_actor_email := coalesce(v_actor_email, v_claims ->> 'email');
      v_actor_name  := coalesce(v_actor_name, v_claims ->> 'email', 'Unknown User');
    else
      v_source := 'automation';
      v_actor_name := 'System / Automation';
    end if;

    insert into public.audit_log (
      occurred_at, actor_id, actor_email, actor_name, source,
      event_category, action, entity_type, entity_id, resident_id,
      field_changes, ip_address, user_agent, notes
    ) values (
      now(), v_actor_id, v_actor_email, v_actor_name, v_source,
      'mutation', 'update', 'lead', NEW.id::text, null,
      v_changes,
      nullif(btrim(split_part(coalesce(v_headers ->> 'x-forwarded-for', ''), ',', 1)), ''),
      v_headers ->> 'user-agent',
      'Lead intake ' || case when TG_OP = 'INSERT' then 'set' else 'changed' end
        || ' (' || array_to_string(v_names, ', ') || ') for lead '
        || btrim(coalesce(NEW.first_name, '') || ' ' || coalesce(NEW.last_name, ''))
    );
  exception when others then
    raise warning 'lead_intake_audit failed for lead % (op=%): % (SQLSTATE %)',
      NEW.id, TG_OP, sqlerrm, sqlstate;
  end;
  return NEW;
end;
$fn$;

revoke all on function public.lead_intake_audit() from public, anon;

drop trigger if exists lead_intake_audit on public.lead;
create trigger lead_intake_audit
  after insert or update of source, source_other, payer_alias_id, payer_not_known,
    using_agent, agent_payment_type, agent_payment_amount, assigned_agent
  on public.lead
  for each row execute function public.lead_intake_audit();

comment on column public.lead.payer_not_known is
  'TRUE = the primary payer is not known yet (lead form "Not known yet"). Never true while payer_alias_id is set (lead_payer_not_known_excludes_payer_check). A lead with neither a payer nor this flag is an older lead that still needs its payer set; nothing guesses one.';

notify pgrst, 'reload schema';
