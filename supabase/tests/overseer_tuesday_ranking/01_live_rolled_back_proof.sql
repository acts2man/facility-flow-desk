-- Overseer Tuesday priority-home ranking: ROLLED-BACK proof for the LIVE database.
-- Run as ONE batch DIRECTLY AFTER the text of supabase/migrations/20261207055500_overseer_tuesday_ranking.sql (same call; assemble.sh builds it).
-- It always ends in RAISE EXCEPTION, so nothing persists. Never apply_migration, never commit. The report is the exception text.
--
-- THIS IS PROVEN WHEN every line below is PASS:
--   * made-up homes 9101-9114 (inserted inside the transaction) rank in exactly the expected order, and split Tuesday / Wednesday as expected:
--       health_safety first; tie -> licensing; tie -> other; full tie -> lowest home number;
--       Met and N/A answers ignored; needs_attention and not_met both count;
--       draft, cancelled, practice, another overseer's and last-week's walkthroughs ignored; a holiday-shifted (Tuesday-dated) one counts;
--       MAR check issues ignored; an unsubmitted home listed first and separate (and it takes no priority slot);
--   * an overseer sees only her own homes; a caregiver, an executive and anon get 42501 and no data;
--   * the function is stable (read-only), definer, with PUBLIC / anon revoked, and its source never names a MAR table;
--   * row counts of the touched tables are identical before and after the calls.
-- Real active logins are borrowed and given test roles / homes INSIDE the transaction only (as 01a_setup.sql of the overseer portal does).
-- Run separate read-only selects before and after for the live row counts (see assemble.sh).

create schema proof_t;
create table proof_t.r (n serial primary key, label text not null, status text not null, detail text);
create table proof_t.u (k text primary key, uid uuid, email text);
create table proof_t.f (hn int primary key, id uuid);
create table proof_t.snap (phase text, tbl text, n bigint);

create function proof_t.ok(p_label text, p_cond boolean, p_detail text default null) returns void language plpgsql as $$
begin
  insert into proof_t.r (label, status, detail)
  values (p_label, case when p_cond is true then 'PASS' else 'FAIL' end, case when p_cond is true then null else p_detail end);
end $$;

-- the function's answer as a real role, or 'err:<sqlstate>'
create function proof_t.call_as(p_uid uuid, p_role text) returns text language plpgsql as $$
declare v jsonb;
begin
  perform set_config('request.jwt.claim.sub', coalesce(p_uid::text, ''), true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_uid, 'role', p_role)::text, true);
  execute 'set local role ' || quote_ident(p_role);
  begin
    v := public.overseer_tuesday_ranking();
  exception when others then
    reset role;
    return 'err:' || sqlstate;
  end;
  reset role;
  return v::text;
end $$;

create function proof_t.nums(j jsonb, k text) returns text language sql as $$
  select coalesce(string_agg(e.v->>'home_number', ',' order by e.o), '')
    from jsonb_array_elements(case k when 'needed' then j->'tuesday'->'needed' when 'priority' then j->'tuesday'->'priority' else j->'wednesday' end)
         with ordinality as e(v, o)
$$;

-- "hs/lic/oth" of one home, wherever it is listed
create function proof_t.cnt(j jsonb, hn int) returns text language sql as $$
  select (e.v->>'health_safety') || '/' || (e.v->>'licensing_compliance') || '/' || (e.v->>'other')
    from (select v from jsonb_array_elements(j->'tuesday'->'priority') v union all select v from jsonb_array_elements(j->'wednesday') v) e(v)
   where (e.v->>'home_number')::int = hn
$$;

create function proof_t.mk(p_over uuid, p_fac uuid, p_status text, p_ws date, p_date date, p_hs int, p_lic int, p_oth int) returns uuid language plpgsql as $$
declare
  w uuid := gen_random_uuid();
  hs text[] := array['P14','P17','P18','P19','P21','P22','P24','P27'];
  li text[] := array['P01','P02','P03','P04','P05','P07','P08','P09'];
  ot text[] := array['P06','P20','P39','C01','C09','C11','C13','F05'];
  i int;
begin
  insert into public.walkthrough (id, facility_id, is_practice, overseer_id, client_key, walkthrough_date, week_start, status, submitted_at)
  values (w, p_fac, p_fac is null, p_over, gen_random_uuid(), p_date, p_ws, p_status, case when p_status = 'submitted' then now() end);
  for i in 1..p_hs  loop insert into public.walkthrough_answer (walkthrough_id, item_id, status) select w, id, case when i % 2 = 0 then 'not_met' else 'needs_attention' end from public.walkthrough_item where code = hs[i]; end loop;
  for i in 1..p_lic loop insert into public.walkthrough_answer (walkthrough_id, item_id, status) select w, id, case when i % 2 = 0 then 'not_met' else 'needs_attention' end from public.walkthrough_item where code = li[i]; end loop;
  for i in 1..p_oth loop insert into public.walkthrough_answer (walkthrough_id, item_id, status) select w, id, case when i % 2 = 0 then 'not_met' else 'needs_attention' end from public.walkthrough_item where code = ot[i]; end loop;
  return w;
end $$;

create function proof_t.counts(p_phase text) returns void language plpgsql as $$
begin
  insert into proof_t.snap select p_phase, 'walkthrough', count(*) from public.walkthrough;
  insert into proof_t.snap select p_phase, 'walkthrough_answer', count(*) from public.walkthrough_answer;
  insert into proof_t.snap select p_phase, 'walkthrough_item', count(*) from public.walkthrough_item;
  insert into proof_t.snap select p_phase, 'facility', count(*) from public.facility;
  insert into proof_t.snap select p_phase, 'user_facility_access', count(*) from public.user_facility_access;
  insert into proof_t.snap select p_phase, 'functional_assignment', count(*) from public.functional_assignment;
  insert into proof_t.snap select p_phase, 'mar_check', count(*) from public.mar_check;
  insert into proof_t.snap select p_phase, 'task', count(*) from public.task;
  insert into proof_t.snap select p_phase, 'system_alert', count(*) from public.system_alert;
end $$;

do $proof$
declare
  ids uuid[]; ems text[]; ws date := public.overseer__week_start(public.overseer__today());
  uA uuid; uB uuid; uC uuid; uCg uuid; uEx uuid; llc text;
  fid uuid; hh int; w uuid; j text; jj jsonb; mc uuid; fn_src text;
begin
  -- ---- borrow five real active logins; their role rows and home rows are replaced INSIDE this transaction only
  select array_agg(id), array_agg(email) into ids, ems from (
    select id, email from public.user_profile
     where coalesce(is_active, false) and email is not null and role is distinct from 'admin'
       and lower(email) not in (select lower(user_email) from public.functional_assignment where assigned_role = 'app_manager')
     order by created_at limit 5) s;
  perform proof_t.ok('setup: five borrowed logins', cardinality(ids) = 5, 'only ' || coalesce(cardinality(ids), 0));
  uA := ids[1]; uB := ids[2]; uC := ids[3]; uCg := ids[4]; uEx := ids[5];
  insert into proof_t.u values ('A', uA, ems[1]), ('B', uB, ems[2]), ('C', uC, ems[3]), ('caregiver', uCg, ems[4]), ('exec', uEx, ems[5]);
  delete from public.functional_assignment where lower(user_email) = any (select lower(x) from unnest(ems) x);
  insert into public.functional_assignment (user_email, assigned_role) values
    (ems[1], 'home_overseer'), (ems[2], 'home_overseer'), (ems[3], 'home_overseer'), (ems[4], 'caregiver'), (ems[5], 'executive_director');
  delete from public.user_facility_access where user_id = any (ids) or lower(coalesce(user_email, '')) = any (select lower(x) from unnest(ems) x);

  -- ---- fourteen made-up homes (real llc, numeric home numbers 9101-9114, no real home has one)
  select llc_id into llc from public.facility where llc_id is not null limit 1;
  perform proof_t.ok('setup: no real home uses 9101-9114', not exists (select 1 from public.facility where home_number ~ '^\d+$' and home_number::int between 9101 and 9114));
  -- inserted in a scrambled order so id / insertion order cannot explain a tie-break
  foreach hh in array array[9107, 9114, 9103, 9110, 9101, 9112, 9105, 9109, 9102, 9113, 9104, 9106, 9111, 9108] loop
    insert into public.facility (name, llc_id, status, facility_type, home_number) values ('#' || hh || ' Test Home ' || hh, llc, 'active', 'main', hh::text) returning id into fid;
    insert into proof_t.f values (hh, fid);
  end loop;
  -- A: 9101-9109, B: 9110 + 9114, C: 9111-9113
  for hh in 9101..9109 loop insert into public.user_facility_access (user_id, user_email, facility_id) select uA, ems[1], id from proof_t.f where proof_t.f.hn = hh; end loop;
  insert into public.user_facility_access (user_id, user_email, facility_id) select uB, ems[2], id from proof_t.f where proof_t.f.hn in (9110, 9114);
  insert into public.user_facility_access (user_id, user_email, facility_id) select uC, ems[3], id from proof_t.f where proof_t.f.hn in (9111, 9112, 9113);

  -- ---- A's walkthroughs for the current week   (hs / lic / oth issues; alternating needs_attention and not_met)
  -- 9107 first (so 9105 sits AFTER it in insertion order): 0/1/0
  perform proof_t.mk(uA, (select id from proof_t.f where hn = 9107), 'submitted', ws, ws, 0, 1, 0);
  perform proof_t.mk(uA, (select id from proof_t.f where hn = 9101), 'submitted', ws, ws, 1, 5, 5);   -- huge licensing / other, but only one health_safety
  w := proof_t.mk(uA, (select id from proof_t.f where hn = 9102), 'submitted', ws, ws, 3, 0, 0);
  perform proof_t.mk(uA, (select id from proof_t.f where hn = 9102), 'cancelled', ws, ws, 6, 0, 0);   -- cancelled twin on 9102: must not count
  perform proof_t.mk(uA, (select id from proof_t.f where hn = 9103), 'submitted', ws, ws, 3, 2, 0);   -- ties 9102 on health -> licensing decides
  perform proof_t.mk(uA, (select id from proof_t.f where hn = 9104), 'submitted', ws, ws, 3, 2, 1);   -- ties 9103 on health and licensing -> other decides
  -- 9105: holiday-shifted (dated Tuesday, same Monday week), 0/1/0, plus Met and N/A answers that must be ignored
  w := proof_t.mk(uA, (select id from proof_t.f where hn = 9105), 'submitted', ws, ws + 1, 0, 1, 0);
  insert into public.walkthrough_answer (walkthrough_id, item_id, status) select w, id, 'met' from public.walkthrough_item where code in ('P14','P17','P18','P19','P21','P22');
  insert into public.walkthrough_answer (walkthrough_id, item_id, status) select w, id, 'na' from public.walkthrough_item where code in ('P02','P03','P04','P06','P20','P39');
  perform proof_t.mk(uA, (select id from proof_t.f where hn = 9106), 'draft', ws, ws, 5, 5, 5);       -- draft: not ranked, listed as needed
  perform proof_t.mk(uA, (select id from proof_t.f where hn = 9108), 'cancelled', ws, ws, 5, 5, 5);   -- cancelled only: needed
  perform proof_t.mk(uA, (select id from proof_t.f where hn = 9109), 'submitted', ws - 7, ws - 7, 5, 5, 5); -- LAST week's: needed this week
  perform proof_t.mk(uA, null, 'submitted', ws, ws, 5, 5, 5);                                         -- practice: ignored
  perform proof_t.mk(uB, (select id from proof_t.f where hn = 9101), 'submitted', ws, ws, 6, 6, 6);   -- another overseer's walkthrough on A's home: ignored for A
  -- MAR on 9107: if MAR counted, 9107 would change
  insert into public.mar_check (id, is_practice, overseer_id, client_key, week_start, status, facility_id)
    values (gen_random_uuid(), false, uA, gen_random_uuid(), ws, 'submitted', (select id from proof_t.f where hn = 9107)) returning id into mc;
  insert into public.mar_check_resident (mar_check_id, resident_id, resident_name, status) values (mc, gen_random_uuid(), 'Test Resident', 'not_met');
  insert into public.mar_check_issue (mar_check_id, resident_id, item_code, status)
    select mc, r.resident_id, c.code, 'needs_attention' from public.mar_check_resident r, (select code from public.mar_check_item order by code limit 4) c where r.mar_check_id = mc;
  -- ---- B (two homes): 9114 0/0/1, 9110 0/0/0.   C (three homes): 9112 1/0/0, 9111 0/0/2, 9113 not submitted
  perform proof_t.mk(uB, (select id from proof_t.f where hn = 9110), 'submitted', ws, ws, 0, 0, 0);
  perform proof_t.mk(uB, (select id from proof_t.f where hn = 9114), 'submitted', ws, ws, 0, 0, 1);
  perform proof_t.mk(uC, (select id from proof_t.f where hn = 9111), 'submitted', ws, ws, 0, 0, 2);
  perform proof_t.mk(uC, (select id from proof_t.f where hn = 9112), 'submitted', ws, ws, 1, 0, 0);

  perform proof_t.counts('before');

  -- ================= A =================
  j := proof_t.call_as(uA, 'authenticated'); jj := case when j like 'err:%' then null else j::jsonb end;
  perform proof_t.ok('A: answered', jj is not null and (jj->>'ok')::boolean, j);
  perform proof_t.ok('A: week_start is this Pacific Monday', jj->>'week_start' = ws::text, jj->>'week_start');
  perform proof_t.ok('A: sees exactly her 9 homes', (jj->>'homes_total')::int = 9, jj->>'homes_total');
  perform proof_t.ok('A: needed (unsubmitted: draft, cancelled-only, last-week-only), first and separate, by home number', proof_t.nums(jj, 'needed') = '9106,9108,9109', proof_t.nums(jj, 'needed'));
  perform proof_t.ok('A: Tuesday priority = top two ranked (tie on health -> licensing -> other)', proof_t.nums(jj, 'priority') = '9104,9103', proof_t.nums(jj, 'priority'));
  perform proof_t.ok('A: Wednesday = the rest, ranked (health first; full tie -> lowest home number)', proof_t.nums(jj, 'wednesday') = '9102,9101,9105,9107', proof_t.nums(jj, 'wednesday'));
  perform proof_t.ok('A: 9104 counts 3/2/1', proof_t.cnt(jj, 9104) = '3/2/1', proof_t.cnt(jj, 9104));
  perform proof_t.ok('A: 9103 counts 3/2/0', proof_t.cnt(jj, 9103) = '3/2/0', proof_t.cnt(jj, 9103));
  perform proof_t.ok('A: 9102 counts 3/0/0 (cancelled twin ignored)', proof_t.cnt(jj, 9102) = '3/0/0', proof_t.cnt(jj, 9102));
  perform proof_t.ok('A: 9101 counts 1/5/5 (B''s walkthrough on her home ignored)', proof_t.cnt(jj, 9101) = '1/5/5', proof_t.cnt(jj, 9101));
  perform proof_t.ok('A: 9105 counts 0/1/0 (Met and N/A ignored; Tuesday-dated walkthrough counts)', proof_t.cnt(jj, 9105) = '0/1/0', proof_t.cnt(jj, 9105));
  perform proof_t.ok('A: 9107 counts 0/1/0 (MAR issues ignored)', proof_t.cnt(jj, 9107) = '0/1/0', proof_t.cnt(jj, 9107));
  perform proof_t.ok('A: no needed home is also ranked', not exists (select 1 from jsonb_array_elements(jj->'tuesday'->'needed') n, jsonb_array_elements(coalesce(jj->'tuesday'->'priority', '[]') || coalesce(jj->'wednesday', '[]')) r where n->>'facility_id' = r->>'facility_id'));
  perform proof_t.ok('A: ranks run 1..6 with no gap', (select string_agg((e->>'rank'), ',' order by (e->>'rank')::int) from (select e from jsonb_array_elements(jj->'tuesday'->'priority') e union all select e from jsonb_array_elements(jj->'wednesday') e) q(e)) = '1,2,3,4,5,6');
  perform proof_t.ok('A: Tuesday carries the MAR checks line', (jj->'tuesday'->>'mar_checks')::boolean is true);
  perform proof_t.ok('A: none of the 14 made-up homes outside hers appears', not exists (select 1 from jsonb_array_elements(jj->'tuesday'->'needed' || jj->'tuesday'->'priority' || jj->'wednesday') e where (e->>'home_number')::int > 9109));

  -- ================= B: two homes -> both Tuesday =================
  j := proof_t.call_as(uB, 'authenticated'); jj := case when j like 'err:%' then null else j::jsonb end;
  perform proof_t.ok('B: sees only her 2 homes', (jj->>'homes_total')::int = 2 and proof_t.nums(jj, 'needed') = '' , j);
  perform proof_t.ok('B: two homes -> both on Tuesday, none Wednesday', proof_t.nums(jj, 'priority') = '9114,9110' and proof_t.nums(jj, 'wednesday') = '', proof_t.nums(jj, 'priority') || ' | ' || proof_t.nums(jj, 'wednesday'));
  perform proof_t.ok('B: none of A''s homes', not exists (select 1 from jsonb_array_elements(jj->'tuesday'->'needed' || jj->'tuesday'->'priority' || jj->'wednesday') e where (e->>'home_number')::int not in (9110, 9114)));
  -- ================= C: one unsubmitted + two ranked =================
  j := proof_t.call_as(uC, 'authenticated'); jj := case when j like 'err:%' then null else j::jsonb end;
  perform proof_t.ok('C: unsubmitted home listed first and separate', proof_t.nums(jj, 'needed') = '9113', proof_t.nums(jj, 'needed'));
  perform proof_t.ok('C: the unsubmitted home takes no priority slot (both ranked homes are priority, Wednesday empty)', proof_t.nums(jj, 'priority') = '9112,9111' and proof_t.nums(jj, 'wednesday') = '', proof_t.nums(jj, 'priority') || ' | ' || proof_t.nums(jj, 'wednesday'));
  -- ================= nobody else gets anything =================
  j := proof_t.call_as(uCg, 'authenticated'); perform proof_t.ok('caregiver: 42501, no data', j = 'err:42501', j);
  j := proof_t.call_as(uEx, 'authenticated'); perform proof_t.ok('executive director: 42501, no data', j = 'err:42501', j);
  j := proof_t.call_as(null, 'anon');         perform proof_t.ok('anon: 42501, no data', j = 'err:42501', j);
  j := proof_t.call_as(gen_random_uuid(), 'authenticated'); perform proof_t.ok('a login with no role row: 42501, no data', j = 'err:42501', j);

  -- ================= shape of the function itself =================
  select prosrc into fn_src from pg_proc where oid = 'public.overseer_tuesday_ranking()'::regprocedure;
  perform proof_t.ok('function is stable (read-only) and security definer', (select provolatile = 's' and prosecdef from pg_proc where oid = 'public.overseer_tuesday_ranking()'::regprocedure));
  perform proof_t.ok('PUBLIC and anon cannot execute; authenticated can', not has_function_privilege('anon', 'public.overseer_tuesday_ranking()', 'execute') and has_function_privilege('authenticated', 'public.overseer_tuesday_ranking()', 'execute')
    and not exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) x where p.oid = 'public.overseer_tuesday_ranking()'::regprocedure and x.grantee = 0));
  -- word-bounded, so the output key 'mar_checks' (the Tuesday MAR line flag) is not mistaken for a table
  perform proof_t.ok('source never names a MAR table', fn_src !~* '\mmar_check(_issue|_item|_notice|_resident)?\M');
  perform proof_t.ok('source never writes (no insert / update / delete / truncate)', fn_src !~* '\m(insert|update|delete|truncate)\M');

  perform proof_t.counts('after');
  perform proof_t.ok('read-only: row counts of the touched tables identical before and after the calls',
    not exists (select 1 from proof_t.snap b join proof_t.snap a on a.tbl = b.tbl and a.phase = 'after' where b.phase = 'before' and a.n <> b.n)
    and (select count(*) from proof_t.snap where phase = 'after') = 9,
    (select string_agg(b.tbl || ' ' || b.n || '->' || a.n, '; ') from proof_t.snap b join proof_t.snap a on a.tbl = b.tbl and a.phase = 'after' where b.phase = 'before' and a.n <> b.n));

  -- once 9113 is submitted it ranks on the next call
  perform proof_t.mk(uC, (select id from proof_t.f where hn = 9113), 'submitted', ws, ws, 2, 0, 0);
  j := proof_t.call_as(uC, 'authenticated'); jj := case when j like 'err:%' then null else j::jsonb end;
  perform proof_t.ok('C: after she submits 9113 it ranks (2 health issues -> first) and the old #2 moves to Wednesday', proof_t.nums(jj, 'needed') = '' and proof_t.nums(jj, 'priority') = '9113,9112' and proof_t.nums(jj, 'wednesday') = '9111', proof_t.nums(jj, 'needed') || ' | ' || proof_t.nums(jj, 'priority') || ' | ' || proof_t.nums(jj, 'wednesday'));

end $proof$;

do $report$
declare p int; f int; t text;
begin
  select count(*) filter (where status = 'PASS'), count(*) filter (where status = 'FAIL') into p, f from proof_t.r;
  select string_agg(status || '  ' || label || coalesce('  [' || detail || ']', ''), E'\n' order by n) into t from proof_t.r;
  raise exception E'ROLLED BACK PROOF: % PASS, % FAIL\n%', p, f, t;
end $report$;
