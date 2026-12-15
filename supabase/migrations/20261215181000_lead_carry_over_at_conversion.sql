-- Lead-to-resident carry-over at conversion.
--
-- WHY. Troy (2026-10-30, corrected 2026-11-15): everything entered on a lead must land on the resident when the lead
-- converts, so nothing is typed twice. Before this, conversion moved only the in-person assessment (client-side remap in
-- ConvertToResidentDialog). Lead notes, working updates, lead documents, the MasterCare Navigator and the pre-assessment
-- flags stayed behind on the lead (read on live 2026-12-15: 10 converted leads, 4 with notes, 1 with a document, 1 with
-- a flag).
--
-- WHAT. One internal function, public.lead_carry_over(lead, dry_run default true), copies onto the lead's resident:
--   1. NOTES      one Administrative resident_note holding lead.notes, every lead working update (date, text) and the
--                 pre-assessment summary / agent notes. Author = the converting login (effective_actor_uuid), role 'system'.
--   2. DOCUMENTS  each lead_document becomes a resident_document pointing at the SAME stored file (no copy, no move);
--                 the type is kept when the resident side knows it, otherwise 'other'; the name says "From lead".
--   3. NAVIGATOR  the MasterCare Long-Term track's Navigator becomes a resident_contact of type 'mastercare_navigator'
--                 (the row MasterCareNavigatorCard reads), unless the resident already has one with that name.
--   4. FLAGS      pre-assessment flags and present lead conditions become resident_health_flag rows (mapping below).
--                 A flag the catalog lacks is added to health_flag first (Troy: "every necessary health flag, even ones
--                 beyond the standard seven"). medication_mgmt is not mapped (nearly every RCFE resident has it).
-- Each copied item is written once in public.lead_carry_over_item (unique per lead + kind + source), so a re-run, a
-- second conversion attempt or a backfill never duplicates anything. Nothing on the lead is changed or deleted.
--
-- WHEN. An AFTER UPDATE OF converted_resident_id trigger on lead, the moment it goes from NULL to a resident, which both
-- conversion routes do (ConvertToResidentDialog and convert_lead_to_returning_resident). It acts only when that
-- resident really came from this lead (resident.source_lead_id = lead.id) or the lead was converted by the
-- returning-resident route (reactivated_existing_resident_at set), so pointing converted_resident_id at an unrelated
-- resident copies nothing. A failure only raises a WARNING: carry-over can never stop a conversion.
--
-- ACCESS. lead_carry_over_item: RLS on, no policy, no grant to any client role (an audit of what was copied).
-- lead_carry_over() and the trigger function: SECURITY DEFINER, no EXECUTE for PUBLIC / anon / authenticated (the
-- trigger and the owner only). The rows it writes land in tables whose own rules already decide who reads them
-- (resident_note by note type, resident_document, resident_contact, resident_health_flag). Touches no billing table.
--
-- BACKFILL. Not run here. Leads converted before this migration are carried over only by an explicit
--   select public.lead_carry_over('<lead id>', false, true);
-- (the third argument accepts a resident converted before source_lead_id existed, when no other lead points at it)
-- run by the owner after reviewing the dry run (default true).

create table if not exists public.lead_carry_over_item (
  id           uuid primary key default gen_random_uuid(),
  lead_id      uuid not null references public.lead(id) on delete cascade,
  resident_id  uuid not null references public.resident(id) on delete cascade,
  kind         text not null check (kind in ('notes','document','navigator','health_flag')),
  source_key   text not null,
  target_id    uuid,
  created_at   timestamptz not null default now(),
  created_by   uuid,
  unique (lead_id, kind, source_key)
);
alter table public.lead_carry_over_item enable row level security;
revoke all on table public.lead_carry_over_item from public, anon, authenticated;

-- The flag mapping in ONE place. Keys are pre-assessment flag names (without the flag_ prefix) and lead_condition codes.
create or replace function public.lead_carry_over_flag_name(p_key text)
returns text language sql immutable set search_path = public, pg_temp as $$
  select case lower(btrim(p_key))
    when 'dementia'            then 'DEMENTIA'
    when 'alzheimers'          then 'DEMENTIA'
    when 'sundowning'          then 'DEMENTIA'
    when 'fall_risk'           then 'FALL RISK'
    when 'aggressive'          then 'BEHAVIOR'
    when 'wandering'           then 'AWOL'
    when 'hospice'             then 'HOSPICE'
    when 'bedridden'           then 'Non-ambulatory'
    when 'oxygen'              then 'OXYGEN'
    when 'wound_care'          then 'WOUND CARE'
    when 'catheter'            then 'CATHETER'
    when 'dialysis'            then 'DIALYSIS'
    when 'two_person_transfer' then '2-PERSON TRANSFER'
    when 'insulin_dependent'   then 'INSULIN DEPENDENT'
    when 'tube_feeding'        then 'TUBE FEEDING'
    when 'allergy'             then 'FOOD/MED ALLERGY'
    else null
  end
$$;
revoke all on function public.lead_carry_over_flag_name(text) from public, anon;

create or replace function public.lead_carry_over(p_lead_id uuid, p_dry_run boolean default true,
                                                  p_allow_unlinked boolean default false)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_lead      public.lead%rowtype;
  v_res       public.resident%rowtype;
  v_actor     uuid := public.effective_actor_uuid(auth.uid());
  v_pa        public.pre_assessment%rowtype;
  v_body      text := '';
  v_updates   text := '';
  v_note_id   uuid;
  v_doc       record;
  v_doc_type  text;
  v_doc_id    uuid;
  v_trk       public.mc_lt_track%rowtype;
  v_contact   uuid;
  v_keys      text[] := '{}';
  v_key       text;
  v_flag      text;
  v_flag_id   uuid;
  v_rhf       uuid;
  v_notes     int := 0; v_docs int := 0; v_navs int := 0; v_flags int := 0;
  v_items     jsonb := '[]'::jsonb;
  r           record;
begin
  select * into v_lead from public.lead where id = p_lead_id;
  if v_lead.id is null then return jsonb_build_object('ok', false, 'error', 'lead_not_found'); end if;
  if v_lead.converted_resident_id is null then return jsonb_build_object('ok', false, 'error', 'lead_not_converted'); end if;
  select * into v_res from public.resident where id = v_lead.converted_resident_id;
  if v_res.id is null then return jsonb_build_object('ok', false, 'error', 'resident_not_found'); end if;
  -- The resident must really come from this lead. p_allow_unlinked (backfill only, never the trigger) also accepts a
  -- resident converted before source_lead_id existed (2026-10-29): source_lead_id NULL and no OTHER lead linked to it.
  if v_res.source_lead_id is distinct from v_lead.id and v_lead.reactivated_existing_resident_at is null
     and not (p_allow_unlinked and v_res.source_lead_id is null
              and not exists (select 1 from public.lead o where o.converted_resident_id = v_res.id and o.id <> v_lead.id)) then
    return jsonb_build_object('ok', false, 'error', 'resident_not_from_this_lead');
  end if;

  -- Newest completed pre-assessment written on the lead (lead-phase rows carry resident_id = lead id).
  select * into v_pa from public.pre_assessment
   where resident_id = v_lead.id order by completed_at desc nulls last, created_at desc limit 1;

  -- 1. NOTES ------------------------------------------------------------------------------------------------------
  if not exists (select 1 from public.lead_carry_over_item where lead_id = v_lead.id and kind = 'notes' and source_key = 'lead') then
    if coalesce(btrim(v_lead.notes), '') <> '' then
      v_body := v_body || E'Lead notes:\n' || btrim(v_lead.notes) || E'\n\n';
    end if;
    for r in select occurred_at, detail from public.lead_event
              where lead_id = v_lead.id and event_type = 'working_update' and coalesce(btrim(detail), '') <> ''
              order by occurred_at loop
      v_updates := v_updates || '- ' || to_char(r.occurred_at at time zone 'America/Los_Angeles', 'Mon DD, YYYY') || ': '
                   || btrim(r.detail) || E'\n';
    end loop;
    if v_updates <> '' then v_body := v_body || E'Working updates:\n' || v_updates || E'\n'; end if;
    if coalesce(btrim(v_pa.summary_notes), '') <> '' then
      v_body := v_body || E'Pre-assessment summary:\n' || btrim(v_pa.summary_notes) || E'\n\n';
    end if;
    if coalesce(btrim(v_pa.internal_agent_notes), '') <> '' then
      v_body := v_body || E'Placement agent notes:\n' || btrim(v_pa.internal_agent_notes) || E'\n\n';
    end if;
    if v_body <> '' then
      v_body := E'Carried over from the lead at conversion.\n\n' || btrim(v_body, E'\n');
      v_notes := 1;
      v_items := v_items || jsonb_build_object('kind', 'notes', 'chars', length(v_body));
      if not p_dry_run then
        insert into public.resident_note (resident_id, llc_id, note_type, body, author_user_id, author_role, pinned)
        values (v_res.id, v_res.llc_id, 'administrative', v_body, v_actor, 'system', false)
        returning id into v_note_id;
        insert into public.lead_carry_over_item (lead_id, resident_id, kind, source_key, target_id, created_by)
        values (v_lead.id, v_res.id, 'notes', 'lead', v_note_id, v_actor);
      end if;
    end if;
  end if;

  -- 2. DOCUMENTS --------------------------------------------------------------------------------------------------
  for v_doc in select * from public.lead_document d where d.lead_id = v_lead.id and d.file_url is not null order by d.uploaded_at loop
    continue when exists (select 1 from public.lead_carry_over_item
                           where lead_id = v_lead.id and kind = 'document' and source_key = v_doc.id::text);
    v_doc_type := case when exists (select 1 from public.resident_document rd where rd.document_type = v_doc.document_type)
                       then v_doc.document_type else 'other' end;
    v_docs := v_docs + 1;
    v_items := v_items || jsonb_build_object('kind', 'document', 'source', v_doc.id, 'type', v_doc_type);
    if not p_dry_run then
      insert into public.resident_document (resident_id, document_type, document_name, file_url, uploaded_at, uploaded_by)
      values (v_res.id, v_doc_type,
              'From lead: ' || coalesce(nullif(btrim(v_doc.document_name), ''), v_doc.document_type, 'document'),
              v_doc.file_url, coalesce(v_doc.uploaded_at, now()), v_doc.uploaded_by)
      returning id into v_doc_id;
      insert into public.lead_carry_over_item (lead_id, resident_id, kind, source_key, target_id, created_by)
      values (v_lead.id, v_res.id, 'document', v_doc.id::text, v_doc_id, v_actor);
    end if;
  end loop;

  -- 3. NAVIGATOR --------------------------------------------------------------------------------------------------
  select * into v_trk from public.mc_lt_track where lead_id = v_lead.id;
  if v_trk.id is not null and coalesce(btrim(v_trk.navigator_name), '') <> ''
     and not exists (select 1 from public.lead_carry_over_item where lead_id = v_lead.id and kind = 'navigator' and source_key = 'mc_lt_track')
     and not exists (select 1 from public.resident_contact c where c.resident_id = v_res.id and c.type = 'mastercare_navigator'
                       and lower(btrim(c.name)) = lower(btrim(v_trk.navigator_name))) then
    v_navs := 1;
    v_items := v_items || jsonb_build_object('kind', 'navigator');
    if not p_dry_run then
      insert into public.resident_contact (resident_id, name, relationship, phone, email, type, notes)
      values (v_res.id, btrim(v_trk.navigator_name), 'MasterCare Navigator', nullif(btrim(v_trk.navigator_phone), ''),
              nullif(btrim(v_trk.navigator_email), ''), 'mastercare_navigator', 'From the lead')
      returning id into v_contact;
      insert into public.lead_carry_over_item (lead_id, resident_id, kind, source_key, target_id, created_by)
      values (v_lead.id, v_res.id, 'navigator', 'mc_lt_track', v_contact, v_actor);
    end if;
  end if;

  -- 4. HEALTH FLAGS -----------------------------------------------------------------------------------------------
  if v_pa.id is not null then
    if v_pa.flag_dementia then v_keys := v_keys || 'dementia'; end if;
    if v_pa.flag_alzheimers then v_keys := v_keys || 'alzheimers'; end if;
    if v_pa.flag_sundowning then v_keys := v_keys || 'sundowning'; end if;
    if v_pa.flag_fall_risk then v_keys := v_keys || 'fall_risk'; end if;
    if v_pa.flag_aggressive then v_keys := v_keys || 'aggressive'; end if;
    if v_pa.flag_wandering then v_keys := v_keys || 'wandering'; end if;
    if v_pa.flag_hospice then v_keys := v_keys || 'hospice'; end if;
    if v_pa.flag_bedridden then v_keys := v_keys || 'bedridden'; end if;
    if v_pa.flag_oxygen then v_keys := v_keys || 'oxygen'; end if;
    if v_pa.flag_wound_care then v_keys := v_keys || 'wound_care'; end if;
    if v_pa.flag_catheter then v_keys := v_keys || 'catheter'; end if;
    if v_pa.flag_dialysis then v_keys := v_keys || 'dialysis'; end if;
    if v_pa.flag_two_person_transfer then v_keys := v_keys || 'two_person_transfer'; end if;
    if v_pa.flag_insulin_dependent then v_keys := v_keys || 'insulin_dependent'; end if;
    if v_pa.flag_tube_feeding then v_keys := v_keys || 'tube_feeding'; end if;
    if coalesce(btrim(v_pa.allergies), '') <> ''
       and lower(regexp_replace(btrim(v_pa.allergies), '[^a-zA-Z/ ]', '', 'g'))
           not in ('none', 'nka', 'nkda', 'na', 'n/a', 'no', 'no known allergies', 'no known drug allergies', 'unknown') then
      v_keys := v_keys || 'allergy';
    end if;
  end if;
  for r in select condition_code from public.lead_condition where lead_id = v_lead.id and present loop
    v_keys := v_keys || r.condition_code;
  end loop;

  foreach v_key in array v_keys loop
    v_flag := public.lead_carry_over_flag_name(v_key);
    continue when v_flag is null;
    continue when exists (select 1 from public.lead_carry_over_item
                           where lead_id = v_lead.id and kind = 'health_flag' and source_key = v_flag);
    continue when exists (select 1 from public.resident_health_flag rhf
                           where rhf.resident_id = v_res.id and lower(btrim(rhf.health_flag_name)) = lower(v_flag));
    continue when v_items @> jsonb_build_array(jsonb_build_object('kind', 'health_flag', 'flag', v_flag));
    v_flags := v_flags + 1;
    v_items := v_items || jsonb_build_object('kind', 'health_flag', 'flag', v_flag);
    if not p_dry_run then
      select id, name into v_flag_id, v_flag from public.health_flag where lower(btrim(name)) = lower(v_flag)
       order by created_at limit 1;
      if v_flag_id is null then
        v_flag := public.lead_carry_over_flag_name(v_key);
        insert into public.health_flag (name) values (v_flag) returning id into v_flag_id;
      end if;
      insert into public.resident_health_flag (resident_id, health_flag_id, health_flag_name)
      values (v_res.id, v_flag_id, v_flag) returning id into v_rhf;
      insert into public.lead_carry_over_item (lead_id, resident_id, kind, source_key, target_id, created_by)
      values (v_lead.id, v_res.id, 'health_flag', public.lead_carry_over_flag_name(v_key), v_rhf, v_actor);
      v_flag_id := null;
    end if;
  end loop;

  return jsonb_build_object('ok', true, 'dry_run', p_dry_run, 'lead_id', v_lead.id, 'resident_id', v_res.id,
                            'notes', v_notes, 'documents', v_docs, 'navigator', v_navs, 'health_flags', v_flags,
                            'items', v_items);
end;
$fn$;
revoke all on function public.lead_carry_over(uuid, boolean, boolean) from public, anon, authenticated;

-- Trigger: run once when a lead is first linked to its resident. Never blocks the conversion.
create or replace function public.lead_carry_over_on_convert()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $fn$
declare v_res jsonb;
begin
  begin
    v_res := public.lead_carry_over(new.id, false, false);
    if not coalesce((v_res ->> 'ok')::boolean, false) and v_res ->> 'error' <> 'resident_not_from_this_lead' then
      raise warning 'lead_carry_over(%) skipped: %', new.id, v_res ->> 'error';
    end if;
  exception when others then
    raise warning 'lead_carry_over(%) failed: % (%)', new.id, sqlerrm, sqlstate;
  end;
  return null;
end;
$fn$;
revoke all on function public.lead_carry_over_on_convert() from public, anon, authenticated;

drop trigger if exists trg_lead_carry_over_on_convert on public.lead;
create trigger trg_lead_carry_over_on_convert
  after update of converted_resident_id on public.lead
  for each row
  when (old.converted_resident_id is null and new.converted_resident_id is not null)
  execute function public.lead_carry_over_on_convert();
