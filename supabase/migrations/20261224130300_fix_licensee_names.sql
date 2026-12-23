-- Licensee name corrections (owner decision 2026-12-23):
-- 1. Homes #6, #26, #27 (LLC-0007) named the wrong person in facility.licensee_name. The licensee is the
--    person already on llc.licensee for LLC-0007; copy that value onto the three homes.
-- 2. LLC-0002's llc.licensee is misspelled ("Grant"); the correct surname is "Gant" (as on home #31).
-- Exact ids / keys. Each part warns and skips on any mismatch; never fails the deploy. Data only.
do $do$
declare
  v_ids uuid[] := array['2e08ac8e-735f-421e-a2ed-3ee02fe905a7','5244396a-034c-42e9-b09c-8fa7cb780dc8',
                        '4530c7c8-bda0-4245-aa5d-d2f5d448a8bf']::uuid[];
  v_name text;
  v_n int;
begin
  select nullif(btrim(licensee), '') into v_name from public.llc where llc_id = 'LLC-0007';
  select count(*) into v_n from public.facility
   where id = any(v_ids) and llc_id = 'LLC-0007' and home_number in ('6','26','27');
  if v_name is null or v_n <> 3 then
    raise warning 'LLC-0007 licensee fix skipped (licensee %, homes %)', coalesce(v_name,'none'), v_n;
  else
    update public.facility set licensee_name = v_name
     where id = any(v_ids) and licensee_name is distinct from v_name;
    get diagnostics v_n = row_count;
    raise notice 'LLC-0007 licensee fix: % home(s) updated', v_n;
  end if;
exception when others then
  raise warning 'LLC-0007 licensee fix skipped: %', sqlerrm;
end
$do$;

do $do$
declare v_n int;
begin
  update public.llc set licensee = 'Murphy Gant'
   where llc_id = 'LLC-0002' and licensee = 'Murphy Grant';
  get diagnostics v_n = row_count;
  raise notice 'LLC-0002 licensee spelling: % row(s) updated', v_n;
exception when others then
  raise warning 'LLC-0002 licensee spelling skipped: %', sqlerrm;
end
$do$;
