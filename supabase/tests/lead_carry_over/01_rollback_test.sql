-- Rolled-back proof for 20261215181000_lead_carry_over_at_conversion.sql.
-- Run as ONE batch: the migration text first (assemble.sh), then this block. It always ends in RAISE EXCEPTION, so
-- nothing persists. Lead ids are live converted leads read on 2026-12-15.
do $proof$
declare
  r jsonb; v text := ''; n int; fails int := 0; passes int := 0;
  before_counts text; after_counts text;
  l_wu   constant uuid := '0f51b066-47c6-4410-b406-76a18f30828b';  -- notes + working update, source_lead_id set
  l_cond constant uuid := '2b6e49bd-d720-493b-bec8-f069bb42c66f';  -- notes + oxygen condition + MC-LT track
  l_doc  constant uuid := '56d52bb3-95a4-49ca-b613-052773a2bc58';  -- one document, resident has no source_lead_id
  l_oth  constant uuid := '787e6aa2-0beb-4c0e-a856-365f0d6c083c';  -- another converted lead
  res_wu uuid; res_cond uuid; res_doc uuid; res_oth uuid;
  procedure_ok boolean;
begin
  select converted_resident_id into res_wu from lead where id = l_wu;
  select converted_resident_id into res_cond from lead where id = l_cond;
  select converted_resident_id into res_doc from lead where id = l_doc;
  select converted_resident_id into res_oth from lead where id = l_oth;

  -- A. dry run over every converted lead writes nothing
  select format('%s/%s/%s/%s/%s/%s', (select count(*) from resident_note), (select count(*) from resident_document),
    (select count(*) from resident_contact), (select count(*) from resident_health_flag), (select count(*) from health_flag),
    (select count(*) from lead_carry_over_item)) into before_counts;
  for r in select public.lead_carry_over(id, true, true) from lead where converted_resident_id is not null loop
    if (r->>'ok')::boolean and ((r->>'notes')::int + (r->>'documents')::int + (r->>'navigator')::int + (r->>'health_flags')::int) > 0 then
      v := v || format(E'\n  dry run %s: notes=%s docs=%s nav=%s flags=%s', r->>'lead_id', r->>'notes', r->>'documents', r->>'navigator', r->>'health_flags');
    end if;
  end loop;
  select format('%s/%s/%s/%s/%s/%s', (select count(*) from resident_note), (select count(*) from resident_document),
    (select count(*) from resident_contact), (select count(*) from resident_health_flag), (select count(*) from health_flag),
    (select count(*) from lead_carry_over_item)) into after_counts;
  if before_counts = after_counts then passes := passes + 1; v := v || E'\nPASS A dry run wrote nothing ' || after_counts;
  else fails := fails + 1; v := v || E'\nFAIL A dry run changed counts ' || before_counts || ' -> ' || after_counts; end if;

  -- B. trigger on a real conversion (relink) copies the notes once, including the working update
  update lead set converted_resident_id = null where id = l_wu;
  update lead set converted_resident_id = res_wu where id = l_wu;
  select count(*) into n from lead_carry_over_item where lead_id = l_wu and kind = 'notes';
  if n = 1 and exists (select 1 from resident_note where resident_id = res_wu and note_type = 'administrative'
                         and body like 'Carried over from the lead%' and body like '%Working updates:%' and body like '%Lead notes:%') then
    passes := passes + 1; v := v || E'\nPASS B trigger copied notes + working update';
  else fails := fails + 1; v := v || E'\nFAIL B notes items=' || n; end if;
  r := public.lead_carry_over(l_wu, false, false);
  if (r->>'notes')::int = 0 and (select count(*) from resident_note where resident_id = res_wu and body like 'Carried over from the lead%') = 1 then
    passes := passes + 1; v := v || E'\nPASS B2 re-run copies nothing again';
  else fails := fails + 1; v := v || E'\nFAIL B2 ' || r::text; end if;

  -- C. navigator + condition flag through the trigger
  update mc_lt_track set navigator_name = 'Proof Navigator', navigator_phone = '916-555-0100', navigator_email = 'nav@example.com'
   where lead_id = l_cond;
  update lead set converted_resident_id = null where id = l_cond;
  update lead set converted_resident_id = res_cond where id = l_cond;
  if exists (select 1 from resident_contact where resident_id = res_cond and type = 'mastercare_navigator' and name = 'Proof Navigator'
               and phone = '916-555-0100' and email = 'nav@example.com') then
    passes := passes + 1; v := v || E'\nPASS C navigator became a mastercare_navigator contact';
  else fails := fails + 1; v := v || E'\nFAIL C navigator missing'; end if;
  if exists (select 1 from resident_health_flag where resident_id = res_cond and upper(health_flag_name) = 'OXYGEN')
     and exists (select 1 from health_flag where upper(name) = 'OXYGEN') then
    passes := passes + 1; v := v || E'\nPASS C2 oxygen condition became the OXYGEN health flag';
  else fails := fails + 1; v := v || E'\nFAIL C2 oxygen flag missing'; end if;
  select count(*) into n from resident_health_flag where resident_id = res_cond and upper(health_flag_name) = 'OXYGEN';
  r := public.lead_carry_over(l_cond, false, false);
  if n = 1 and (r->>'health_flags')::int = 0 and (r->>'navigator')::int = 0 then
    passes := passes + 1; v := v || E'\nPASS C3 re-run adds no second flag or contact';
  else fails := fails + 1; v := v || E'\nFAIL C3 ' || n || ' ' || r::text; end if;

  -- D. a resident converted before source_lead_id existed: the trigger skips it, the backfill flag accepts it
  update lead set converted_resident_id = null where id = l_doc;
  update lead set converted_resident_id = res_doc where id = l_doc;
  if not exists (select 1 from lead_carry_over_item where lead_id = l_doc) then
    passes := passes + 1; v := v || E'\nPASS D trigger skipped the unlinked resident';
  else fails := fails + 1; v := v || E'\nFAIL D trigger copied onto an unlinked resident'; end if;
  r := public.lead_carry_over(l_doc, false, true);
  if (r->>'documents')::int = 1 and exists (select 1 from resident_document rd join lead_document ld on ld.file_url = rd.file_url
                                              where rd.resident_id = res_doc and ld.lead_id = l_doc and rd.document_name like 'From lead:%') then
    passes := passes + 1; v := v || E'\nPASS D2 backfill copied the document, same stored file';
  else fails := fails + 1; v := v || E'\nFAIL D2 ' || r::text; end if;

  -- E. pointing a lead at somebody else's resident copies nothing
  update lead set converted_resident_id = null where id = l_oth;
  update lead set converted_resident_id = res_wu where id = l_oth;
  if not exists (select 1 from lead_carry_over_item where lead_id = l_oth) then
    passes := passes + 1; v := v || E'\nPASS E wrong resident: nothing copied';
  else fails := fails + 1; v := v || E'\nFAIL E copied onto another lead''s resident'; end if;
  r := public.lead_carry_over(l_oth, false, true);
  if r->>'error' = 'resident_not_from_this_lead' then
    passes := passes + 1; v := v || E'\nPASS E2 backfill also refuses a resident another lead points at';
  else fails := fails + 1; v := v || E'\nFAIL E2 ' || r::text; end if;

  -- F. no client role can run it or read the log
  if not has_function_privilege('authenticated', 'public.lead_carry_over(uuid,boolean,boolean)', 'execute')
     and not has_function_privilege('anon', 'public.lead_carry_over(uuid,boolean,boolean)', 'execute')
     and not has_table_privilege('authenticated', 'public.lead_carry_over_item', 'select')
     and not has_table_privilege('anon', 'public.lead_carry_over_item', 'select')
     and (select relrowsecurity from pg_class where oid = 'public.lead_carry_over_item'::regclass) then
    passes := passes + 1; v := v || E'\nPASS F locked: no client execute, no client read, RLS on';
  else fails := fails + 1; v := v || E'\nFAIL F grants'; end if;

  raise exception 'ROLLED BACK. % passed, % failed.%', passes, fails, v;
end
$proof$;
