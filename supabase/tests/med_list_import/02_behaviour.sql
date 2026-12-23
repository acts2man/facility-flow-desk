-- Medication list import (migration 20261224041700): behaviour on a throwaway cluster. Invented residents and drugs only.
\set ON_ERROR_STOP 1
create temp table r (n serial, ok boolean, what text);
grant all on r to public; grant all on sequence r_n_seq to public;
create function pg_temp.ck(b boolean, w text) returns void language sql as $$ insert into r (ok, what) values (coalesce(b, false), w) $$;
create function pg_temp.as_user(p text) returns void language sql as $$ select set_config('request.jwt.claim.sub', p, false) $$;

insert into public.resident values ('00000000-0000-0000-0000-0000000000c1', 'Test', 'One'), ('00000000-0000-0000-0000-0000000000c2', 'Test', 'Two');
insert into public.t_edit values ('00000000-0000-0000-0000-0000000000a1');
insert into public.t_overseer values ('00000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000c1');
insert into public.medication (id, resident_id, medication_name, dosage, frequency) values
  ('10000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000c1', 'Examplol', '10 mg', 'Twice daily (8AM, 5PM)'),
  ('10000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-0000000000c1', 'Otherex', '5 mg', 'Once daily (8AM)'),
  ('10000000-0000-0000-0000-000000000009', '00000000-0000-0000-0000-0000000000c2', 'Elsewhere', '1 mg', 'Once daily');

create function pg_temp.file(p_res uuid, p_owner uuid) returns text language plpgsql as $$
declare v text := p_res::text || '/' || gen_random_uuid()::text || '.pdf';
begin insert into storage.objects (bucket_id, name, owner) values ('medication-lists', v, p_owner); return v; end $$;

-- A. starting
do $$ declare p text; v jsonb; e text; res uuid := '00000000-0000-0000-0000-0000000000c1';
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  p := pg_temp.file(res, '00000000-0000-0000-0000-0000000000a1');
  v := public.med_list_read_start(res, p, 'list.pdf', 'complete');
  perform pg_temp.ck((v ->> 'ok')::boolean, 'A1 an edit-level login starts a read');
  begin perform public.med_list_read_start(res, p); e := 'none'; exception when others then e := sqlerrm; end;
  perform pg_temp.ck(e like '%already read%', 'A2 the same file twice is refused');
  begin perform public.med_list_read_start(res, pg_temp.file(res, '00000000-0000-0000-0000-0000000000ff')); e := 'none'; exception when others then e := sqlerrm; end;
  perform pg_temp.ck(e like '%not found%', 'A3 a file uploaded by someone else is refused');
  begin perform public.med_list_read_start(res, pg_temp.file('00000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000a1')); e := 'none'; exception when others then e := sqlerrm; end;
  perform pg_temp.ck(e like '%not stored under this resident%', 'A4 a file under another resident is refused');
  begin perform public.med_list_read_start(res, p, null, 'bogus'); e := 'none'; exception when others then e := sqlstate; end;
  perform pg_temp.ck(e = '22023', 'A5 an unknown scope is refused');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
  begin perform public.med_list_read_start(res, pg_temp.file(res, '00000000-0000-0000-0000-0000000000b1')); e := 'none'; exception when others then e := sqlstate; end;
  perform pg_temp.ck(e = '42501', 'A6 an overseer cannot upload (MAR is view-only)');
  perform set_config('request.jwt.claim.sub', '', false);
  begin perform public.med_list_read_start(res, p); e := 'none'; exception when others then e := sqlstate; end;
  perform pg_temp.ck(e = '42501', 'A7 signed out is refused');
end $$;

-- B. limit: 15 per resident per day
do $$ declare res uuid := '00000000-0000-0000-0000-0000000000c2'; v jsonb; i int; last jsonb;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  for i in 1..15 loop last := public.med_list_read_start(res, pg_temp.file(res, '00000000-0000-0000-0000-0000000000a1')); end loop;
  v := public.med_list_read_start(res, pg_temp.file(res, '00000000-0000-0000-0000-0000000000a1'));
  perform pg_temp.ck(not (v ->> 'ok')::boolean and v ->> 'reason' = 'rate_limited', 'B1 the 16th read for one resident in a day is rate limited');
end $$;

-- C. finish: validation of what the AI proposes
create function pg_temp.pending(p_res uuid) returns uuid language plpgsql as $$
declare v jsonb;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  delete from public.med_list_import where requested_at > now() - interval '1 second' and false;
  update public.med_list_import set requested_at = now() - interval '2 days' where resident_id = p_res and false;
  v := public.med_list_read_start(p_res, pg_temp.file(p_res, '00000000-0000-0000-0000-0000000000a1'));
  return (v ->> 'import_id')::uuid;
end $$;
-- free the day's budget so section C can run (a test-only back-dating of the cost log)
update public.med_list_import set requested_at = now() - interval '3 days';
do $$ declare res uuid := '00000000-0000-0000-0000-0000000000c1'; imp uuid; v jsonb; n int; e text;
begin
  imp := pg_temp.pending(res);
  v := public.med_list_read_finish(imp, true, null, 'sum', '2026-12-01', jsonb_build_array(
    jsonb_build_object('action','change','medication_id','10000000-0000-0000-0000-000000000001','name','Examplol','dosage','20 mg','confidence','high','source_text','Examplol 20 mg'),
    jsonb_build_object('action','change','medication_id','10000000-0000-0000-0000-000000000009','name','Elsewhere','dosage','2 mg','confidence','high'),
    jsonb_build_object('action','add','name','Newdrug','dosage','1 mg','confidence','high','source_text','Newdrug 1 mg'),
    jsonb_build_object('action','add','name','Shaky','confidence','low'),
    jsonb_build_object('action','discontinue','medication_id','10000000-0000-0000-0000-000000000002','name','Otherex','confidence','medium'),
    jsonb_build_object('action','keep','medication_id','10000000-0000-0000-0000-000000000001','name','Examplol','confidence','high'),
    jsonb_build_object('action','drop table','name','x')));
  perform pg_temp.ck((v ->> 'ok')::boolean, 'C1 finish saves');
  perform pg_temp.ck((select action from public.med_list_import_line where import_id = imp and line_no = 1) = 'change'
    and (select current_dosage from public.med_list_import_line where import_id = imp and line_no = 1) = '10 mg', 'C2 a change line snapshots the MAR value in SQL');
  perform pg_temp.ck((select action from public.med_list_import_line where import_id = imp and line_no = 2) = 'unclear', 'C3 a medication of ANOTHER resident is demoted to unclear');
  perform pg_temp.ck((select action from public.med_list_import_line where import_id = imp and line_no = 4) = 'unclear', 'C4 a low-confidence add is unclear');
  perform pg_temp.ck((select decision from public.med_list_import_line where import_id = imp and line_no = 6) = 'no_change', 'C5 keep needs no decision');
  perform pg_temp.ck((select action from public.med_list_import_line where import_id = imp and line_no = 7) = 'unclear', 'C6 an unknown action word is unclear');
  v := public.med_list_read_finish(imp, true);
  perform pg_temp.ck(not (v ->> 'ok')::boolean, 'C7 finishing twice does nothing');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  set local role authenticated;
  begin perform public.med_list_read_finish(imp, true); e := 'none'; exception when others then e := sqlstate; end;
  reset role;
  perform pg_temp.ck(e = '42501', 'C8 a signed-in login cannot call finish (service_role only)');
end $$;

-- D. deciding
do $$ declare res uuid := '00000000-0000-0000-0000-0000000000c1'; imp uuid; l1 uuid; l3 uuid; l4 uuid; l5 uuid; v jsonb; e text;
begin
  select import_id into imp from public.med_list_import_line where line_no = 7 and action = 'unclear' and source_text is null limit 1;
  select id into l1 from public.med_list_import_line where import_id = imp and line_no = 1;
  select id into l3 from public.med_list_import_line where import_id = imp and line_no = 3;
  select id into l4 from public.med_list_import_line where import_id = imp and line_no = 4;
  select id into l5 from public.med_list_import_line where import_id = imp and line_no = 5;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b1');
  begin perform public.med_list_line_decide(l1, 'apply'); e := 'none'; exception when others then e := sqlstate; end;
  perform pg_temp.ck(e = '42501', 'D1 an overseer cannot approve');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  v := public.med_list_line_decide(l4, 'apply');
  perform pg_temp.ck(not (v ->> 'ok')::boolean, 'D3 an unclear line can never be applied');
  -- stale: someone edits the MAR row after the read
  update public.medication set dosage = '15 mg' where id = '10000000-0000-0000-0000-000000000001';
  v := public.med_list_line_decide(l1, 'apply');
  perform pg_temp.ck(not (v ->> 'ok')::boolean and (select dosage from public.medication where id = '10000000-0000-0000-0000-000000000001') = '15 mg',
    'D4 a change is refused when the MAR changed since the read; the MAR is untouched');
  update public.medication set dosage = '10 mg' where id = '10000000-0000-0000-0000-000000000001';
  v := public.med_list_line_decide(l1, 'apply');
  perform pg_temp.ck((v ->> 'ok')::boolean and (select dosage from public.medication where id = '10000000-0000-0000-0000-000000000001') = '20 mg'
    and (select frequency from public.medication where id = '10000000-0000-0000-0000-000000000001') = 'Twice daily (8AM, 5PM)', 'D5 applying a change edits only the proposed field');
  v := public.med_list_line_decide(l1, 'apply');
  perform pg_temp.ck(not (v ->> 'ok')::boolean, 'D6 a line cannot be applied twice');
  v := public.med_list_line_decide(l3, 'apply');
  perform pg_temp.ck((v ->> 'ok')::boolean and exists (select 1 from public.medication where resident_id = res and medication_name = 'Newdrug'
      and start_date is null and prescribing_physician is null and status = 'active'), 'D7 an add makes an active row with no invented start date or prescriber');
  update public.med_list_import_line set decision = 'pending' where id = l3;
  v := public.med_list_line_decide(l3, 'apply');
  perform pg_temp.ck(not (v ->> 'ok')::boolean and (select count(*) from public.medication where medication_name = 'Newdrug') = 1, 'D8 an add is refused when that drug is already active (no duplicate)');
  v := public.med_list_line_decide(l5, 'apply');
  perform pg_temp.ck((v ->> 'ok')::boolean and (select status from public.medication where id = '10000000-0000-0000-0000-000000000002') = 'discontinued'
    and exists (select 1 from public.medication where id = '10000000-0000-0000-0000-000000000002'), 'D9 stop sets discontinued and deletes nothing');
  v := public.med_list_import_close(imp);
  perform pg_temp.ck((select status from public.med_list_import where id = imp) = 'closed'
    and not exists (select 1 from public.med_list_import_line where import_id = imp and decision = 'pending'), 'D10 closing rejects what is left');
end $$;

-- E. who can read the proposals (RLS as each role)
do $$ declare n int;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1'); set local role authenticated;
  select count(*) into n from public.med_list_import_line; perform pg_temp.ck(n > 0, 'E1 edit level reads proposals');
  reset role; perform pg_temp.as_user('00000000-0000-0000-0000-0000000000b1'); set local role authenticated;
  select count(*) into n from public.med_list_import where resident_id = '00000000-0000-0000-0000-0000000000c2';
  perform pg_temp.ck(n = 0, 'E2 an overseer sees nothing for a resident outside her homes');
  select count(*) into n from public.med_list_import where resident_id = '00000000-0000-0000-0000-0000000000c1';
  perform pg_temp.ck(n > 0, 'E3 an overseer can read (not approve) lists of her own homes');
  begin insert into public.med_list_import (resident_id, requested_by, file_path) values ('00000000-0000-0000-0000-0000000000c1', gen_random_uuid(), 'x'); n := -1;
  exception when others then n := -2; end;
  perform pg_temp.ck(n = -2, 'E4 no client can insert a list row directly');
  reset role; perform pg_temp.as_user('00000000-0000-0000-0000-0000000000f0'); set local role authenticated;
  select count(*) into n from public.med_list_import; perform pg_temp.ck(n = 0, 'E5 any other login sees nothing');
  reset role; set local role anon;
  begin perform count(*) from public.med_list_import; n := -1; exception when others then n := -2; end;
  perform pg_temp.ck(n = -2, 'E6 anon has no access');
  reset role;
end $$;

select case when ok then 'PASS' else 'FAIL' end || ' | ' || what as result from r order by n;
select count(*) filter (where not ok) as failed, count(*) filter (where ok) as passed from r;
