-- each scenario: discharge or transfer, print the invoices created (period, amount) and skip reasons
\set QUIET on
create temp table out (scn text, kind text, detail text);
do $$
declare r uuid; res jsonb; nb uuid;
  procedure_cases text[][] := array[
    -- tag, alias, last billed end, paused at (PT), active, action, date
    ['1','mc','2026-11-30','', 'true','discharge','2026-12-10'],
    ['2','mc','2026-11-30','2026-12-05 10:00','false','discharge','2026-12-20'],
    ['3','mc','2026-11-30','2026-11-20 10:00','false','discharge','2026-12-20'],
    ['4','mc','2026-10-31','2026-11-10 10:00','false','discharge','2026-12-15'],
    ['5','mc','2026-10-31','2026-11-10 10:00','false','transfer','2026-12-05'],
    ['6','mc','2026-11-30','', 'true','transfer','2026-12-05'],
    ['7','mc','2026-11-30','2026-11-20 10:00','false','transfer','2026-12-05'],
    ['8','mc','2026-11-30','2026-12-05 10:00','true','discharge','2026-12-20'],
    ['9','other','2026-11-30','2026-12-05 10:00','false','discharge','2026-12-20'],
    ['10','mc','2026-11-30','2026-12-12 23:30','false','transfer','2026-12-20'],
    ['11','mc','2026-11-30','2026-12-05 10:00','false','discharge_noreader','2026-12-20'],
    ['12','mc','2026-11-30','2026-12-01 09:00','false','discharge','2026-12-20']
  ];
  c text[]; i int; v_alias uuid;
begin
  for i in 1..array_length(procedure_cases,1) loop
    c := procedure_cases[i:i][1:7];
    v_alias := case when c[1][2]='mc' then 'c0000000-0000-0000-0000-000000000001'::uuid else 'c0000000-0000-0000-0000-000000000002'::uuid end;
    r := make_case(c[1][1]::int, v_alias, c[1][3]::date, nullif(c[1][4],'')::timestamp at time zone 'America/Los_Angeles', c[1][5]::boolean);
    if c[1][6] like 'discharge%' then
      if c[1][6] = 'discharge_noreader' then
        perform set_config('request.jwt.claim.sub', gen_random_uuid()::text, true); perform set_config('test.reader','off', true);
      end if;
      res := discharge_resident(r, c[1][7]::date);
      perform set_config('request.jwt.claim.sub', '', true); perform set_config('test.reader','on', true);
      insert into out select c[1][1], 'skip', s->>'reason' from jsonb_array_elements(res->'skipped') s;
    else
      select b.id into nb from bed b where b.room_id='a0000000-0000-0000-0000-00000000000b' and b.status='vacant' and not exists (select 1 from assignment a where a.bed_id=b.id) limit 1;
      update assignment set end_date = c[1][7]::date - 1, status='completed' where resident_id=r and status='active';
      insert into assignment (resident_id, bed_id, start_date, status) values (r, nb, c[1][7]::date, 'active');
      res := jsonb_build_object('final_invoice', generate_transfer_final_invoice(r, 'f0000000-0000-0000-0000-00000000000a', c[1][7]::date, '2026-12-26'));
      insert into out select c[1][1], 'skip', s->>'reason' from jsonb_array_elements(res->'final_invoice'->'skipped') s;
      if res->'final_invoice'->>'error' is not null then insert into out values (c[1][1],'error',res->'final_invoice'->>'error'); end if;
    end if;
    insert into out select c[1][1], 'invoice', ai.period_start||'..'||ai.period_end||' $'||ai.total||' '||f.name
      from accounting_invoice ai join facility f on f.id=ai.facility_id where ai.resident_id=r and ai.number not like 'PRIOR-%' order by ai.period_start;
  end loop;
end $$;
select scn, kind, detail from out order by scn::int, kind, detail;
