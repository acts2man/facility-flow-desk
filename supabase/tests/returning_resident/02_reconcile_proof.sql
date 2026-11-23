-- Migration 20261123011500: the repository now matches the function running in production, a replay cannot leave two
-- overloads behind, and the three functions from the 2026-07-23 migration are no longer executable by `anon`.
\set ON_ERROR_STOP 1
create or replace function pg_temp.ck4(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;
create or replace function pg_temp.err4(p_sql text, p_like text, p_label text) returns void language plpgsql as $$
begin
  begin execute p_sql; exception when others then
    if sqlerrm ilike p_like or sqlstate ilike p_like then raise notice 'PASS %', p_label; return; end if;
    raise exception 'FAIL %: wrong error % / %', p_label, sqlstate, sqlerrm;
  end;
  raise exception 'FAIL %: statement was allowed', p_label;
end $$;
grant execute on function pg_temp.ck4(boolean, text) to anon, authenticated, service_role;
grant execute on function pg_temp.err4(text, text, text) to anon, authenticated, service_role;

-- 1. ONE overload, and it is the 10-argument one --------------------------------------------------------------------
-- This file is applied AFTER the committed 20260723182227 (which creates the 8-argument version) and after the
-- conversion migration, i.e. in replay order. Before this change the cluster ended up with both.
select pg_temp.ck4((select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                     where n.nspname = 'public' and p.proname = 'reactivate_resident') = 1,
                   'exactly one reactivate_resident exists after a full replay - no ambiguous overload');
select pg_temp.ck4((select pg_get_function_identity_arguments(p.oid) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
                     where n.nspname = 'public' and p.proname = 'reactivate_resident')
                   = 'p_resident_id uuid, p_move_in_date date, p_facility_id uuid, p_profiles jsonb, p_move_in_time time without time zone, p_bed_id uuid, p_notes text, p_dry_run boolean, p_override_do_not_readmit boolean, p_override_reason text',
                   'and it is the 10-argument version, with the do-not-readmit override and its reason');

-- 2. The body is the one running in production, byte for byte ---------------------------------------------------------
-- md5 of prosrc read from live (ntkmjjfjlipdqxkykrtw) on 2026-11-23. If a single character of the transcription were
-- wrong, this fails - which is the only way to claim "verbatim" honestly.
-- Substitute the ONE documented fix back out. What is left must be exactly what live is running, so the claim
-- "live plus one stated change, and nothing else" is checked rather than asserted.
do $$
declare v_src text; v_back text;
begin
  select p.prosrc into v_src from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'reactivate_resident';
  v_back := replace(v_src, '  v_bed record; v_old_bed uuid; v_room_id uuid;', '  v_bed record; v_old_bed uuid;');
  v_back := replace(v_back, E'''bed'', v_bed.bed_label);\n    v_room_id := v_bed.room_id;', '''bed'', v_bed.bed_label);');
  v_back := replace(v_back, 'coalesce(v_room_id, assigned_room_id)', 'coalesce(v_bed.room_id, assigned_room_id)');
  perform pg_temp.ck4(md5(v_back) = '7f6dd152ec91a9d4ea7571e688a1ebd3',
    'with the one documented fix substituted back out, the body is byte-identical to live (md5 of prosrc)');
  perform pg_temp.ck4(length(v_back) = 7878, 'and the same length, 7878 bytes');
  perform pg_temp.ck4(v_src <> v_back, 'the fix really is present in what was committed');
end $$;

-- 3. The two defects the committed version carried are gone -----------------------------------------------------------
do $$
declare v_def text;
begin
  select pg_get_functiondef(p.oid) into v_def from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public' and p.proname = 'reactivate_resident';
  perform pg_temp.ck4(v_def ilike '%insert into assignment%', 'it creates the assignment, so the resident is placed');
  perform pg_temp.ck4(v_def ilike '%update bed set status = ''occupied''%', 'it occupies the bed');
  perform pg_temp.ck4(v_def ilike '%update bed set status = ''vacant''%', 'and releases the old one when nothing else holds it');
  perform pg_temp.ck4(v_def ilike '%assigned_bed_id%' and v_def ilike '%assigned_room_id%',
                      'and syncs the denormalised bed and room copies');
  perform pg_temp.ck4(v_def ilike '%DO NOT READMIT%', 'it refuses a do-not-readmit resident');
  perform pg_temp.ck4(v_def ilike '%is not in the selected home%' and v_def ilike '%is already occupied%',
                      'and refuses a bed in the wrong home or one already taken');
end $$;

-- 3b. The crash this fixes: reactivating with NO bed ------------------------------------------------------------------
-- On live, the resident UPDATE reads v_bed.room_id unconditionally while v_bed is only filled in when a bed is given,
-- so PL/pgSQL raises 'record "v_bed" is not assigned yet'. That made the function's own "no bed selected" path
-- unreachable - and convert_lead_to_returning_resident defaults p_bed_id to NULL, so a conversion with no bed chosen
-- failed with an internal error.
-- 01_proof converted that lead and reactivated that resident, so put both back to the state this exercises.
update public.resident set status = 'discharged', discharge_date = '2026-06-30', do_not_readmit = false
 where id = '66666666-6666-6666-6666-666666666666';
update public.lead set status = 'pre_assessment', converted_resident_id = null, reactivated_existing_resident_at = null
 where id = '99999999-9999-9999-9999-999999999999';
set test.uid = '11111111-1111-1111-1111-111111111111';
do $$
declare v jsonb;
begin
  v := public.reactivate_resident(
         p_resident_id => '66666666-6666-6666-6666-666666666666',
         p_move_in_date => '2026-12-01',
         p_facility_id => '33333333-3333-3333-3333-333333333333',
         p_dry_run => true);
  perform pg_temp.ck4((v->>'ok')::boolean, 'reactivating with NO bed no longer raises: the dry run comes back');
  perform pg_temp.ck4((v->'actions')::text ilike '%no_bed_assigned%',
    'and takes the function''s own intended path, warning that the resident would be UNPLACED');
  perform pg_temp.ck4((v->'bed')::text = 'null', 'with no bed in the preview');
end $$;
-- The same call through the returning-resident route, which is where this is reachable from the CRM.
do $$
declare v jsonb;
begin
  v := public.convert_lead_to_returning_resident(
         '99999999-9999-9999-9999-999999999999'::uuid, '66666666-6666-6666-6666-666666666666'::uuid,
         '2026-12-01'::date, '33333333-3333-3333-3333-333333333333'::uuid, null, '[]'::jsonb, null, null, true);
  perform pg_temp.ck4((v->>'ok')::boolean,
    'and a returning-resident conversion with no bed chosen previews instead of failing with an internal error');
end $$;
reset test.uid;

-- 4. Only signed-in callers ---------------------------------------------------------------------------------------------
do $$
declare r record;
begin
  for r in select p.oid, p.proname, p.oid::regprocedure::text as sig
             from pg_proc p join pg_namespace n on n.oid = p.pronamespace
            where n.nspname = 'public'
              and p.proname in ('reactivate_resident', 'suggest_billing_rate', 'find_possible_duplicate_residents')
  loop
    perform pg_temp.ck4(not has_function_privilege('anon', r.oid, 'EXECUTE'),
                        'anon cannot execute ' || r.proname || ' (it inherited the default PUBLIC grant until now)');
    perform pg_temp.ck4(has_function_privilege('authenticated', r.oid, 'EXECUTE'),
                        'and a signed-in user still can: ' || r.proname);
  end loop;
  perform pg_temp.ck4(not has_function_privilege('anon', 'public.convert_lead_to_returning_resident(uuid, uuid, date, uuid, uuid, jsonb, time without time zone, text, boolean)'::regprocedure, 'EXECUTE'),
                      'and the conversion route is still closed to anon');
end $$;

-- 5. The conversion still refuses everything it refused before ---------------------------------------------------------
-- Re-checked AFTER the reconciliation, because the call inside the conversion function changed. 01_proof left the
-- resident ACTIVE (it reactivated them), so put them back to discharged first - otherwise every refusal below would be
-- answered by the "not discharged" test and prove nothing about the others.
update public.resident set status = 'discharged', discharge_date = '2026-06-30', do_not_readmit = false
 where id = '66666666-6666-6666-6666-666666666666';
update public.lead set status = 'pre_assessment', converted_resident_id = null, reactivated_existing_resident_at = null
 where id = '99999999-9999-9999-9999-999999999999';

set test.uid = '11111111-1111-1111-1111-111111111111';
select pg_temp.err4(
  'select public.convert_lead_to_returning_resident(''99999999-9999-9999-9999-99999999999c''::uuid, ''66666666-6666-6666-6666-666666666666''::uuid, ''2026-12-01''::date, ''33333333-3333-3333-3333-333333333333''::uuid)',
  '%not a confident match%', 'a lead for a different person is still refused');
select pg_temp.err4(
  'select public.convert_lead_to_returning_resident(''99999999-9999-9999-9999-99999999999d''::uuid, ''66666666-6666-6666-6666-666666666666''::uuid, ''2026-12-01''::date, ''33333333-3333-3333-3333-333333333333''::uuid)',
  '%closed%', 'a closed-lost lead is still refused');
select pg_temp.err4(
  'select public.convert_lead_to_returning_resident(''99999999-9999-9999-9999-99999999999b''::uuid, ''88888888-8888-8888-8888-888888888888''::uuid, ''2026-12-01''::date, ''33333333-3333-3333-3333-333333333333''::uuid)',
  '%not discharged%', 'an ACTIVE resident is still refused: this route is only for a returning one');
reset test.uid;
set test.uid = '22222222-2222-2222-2222-222222222222';
select pg_temp.err4(
  'select public.convert_lead_to_returning_resident(''99999999-9999-9999-9999-999999999999''::uuid, ''66666666-6666-6666-6666-666666666666''::uuid, ''2026-12-01''::date, ''33333333-3333-3333-3333-333333333333''::uuid)',
  '42501', 'and a placement seat that may not reactivate is still refused');
reset test.uid;

-- 6. Do Not Readmit, through the real reconciled function ---------------------------------------------------------------
update public.resident set do_not_readmit = true where id = '66666666-6666-6666-6666-666666666666';
set test.uid = '11111111-1111-1111-1111-111111111111';
select pg_temp.err4(
  'select public.convert_lead_to_returning_resident(''99999999-9999-9999-9999-999999999999''::uuid, ''66666666-6666-6666-6666-666666666666''::uuid, ''2026-12-01''::date, ''33333333-3333-3333-3333-333333333333''::uuid)',
  '%DO NOT READMIT%', 'a flagged resident is refused by the conversion route, which exposes no override');
select pg_temp.err4(
  'select public.reactivate_resident(''66666666-6666-6666-6666-666666666666''::uuid, ''2026-12-01''::date, ''33333333-3333-3333-3333-333333333333''::uuid)',
  '%DO NOT READMIT%', 'and reactivate_resident itself refuses a flagged resident with no override');
do $$
declare v jsonb;
begin
  -- The override path, still a DRY RUN, so nothing is written. It is the only route that may clear the flag, and the
  -- reason it demands is recorded on the resident.
  v := public.reactivate_resident(
         p_resident_id => '66666666-6666-6666-6666-666666666666',
         p_move_in_date => '2026-12-01',
         p_facility_id => '33333333-3333-3333-3333-333333333333',
         p_dry_run => true,
         p_override_do_not_readmit => true,
         p_override_reason => 'Owner cleared it after review');
  perform pg_temp.ck4((v->>'ok')::boolean and (v->>'dry_run')::boolean,
                      'with an explicit override and a reason, the dry run previews the reactivation');
  perform pg_temp.ck4((v->'actions')::text ilike '%do_not_readmit_overridden%',
                      'and records that the flag would be cleared, with the reason');
end $$;
reset test.uid;
select pg_temp.ck4((select do_not_readmit from public.resident where id = '66666666-6666-6666-6666-666666666666'),
                   'the dry run wrote nothing: the resident is still flagged');
