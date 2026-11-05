-- Assertions on the AFTER database (live functions + the migration), reading
-- zz_result written by 04_scenarios.sql plus a few direct checks. Each check
-- raises with its name on failure; the last line prints the count passed.

create or replace function zz_get(p_test text, p_step text, p_key text) returns text
language sql stable as $$
  select value from zz_result where test = p_test and step = p_step and key = p_key order by seq desc limit 1
$$;

create temp table zz_check (name text, expected text, actual text) on commit preserve rows;

do $$
declare
  d0 date := (now() at time zone 'America/Los_Angeles')::date;
  fri date;
  ok int := 0;
  procedure_check text;
  v text;
  e uuid;
begin
  fri := d0 + ((5 - extract(dow from d0)::int + 7) % 7);
  if fri = d0 then fri := d0 + 7; end if;

  insert into zz_check values
  -- B: a resend on a non-MasterCare case
  ('P1 resend stored as reminder_resent', 'reminder_resent', zz_get('P1','1 after resend','effort.outcome_stored')),
  ('P1 resend leaves last_attempt_date',  (d0-20)::text,     zz_get('P1','1 after resend','case.last_attempt_date')),
  ('P1 resend leaves attempt_count',      '1',               zz_get('P1','1 after resend','case.attempt_count')),
  ('P1 resend leaves item open',          'open',            zz_get('P1','1 after resend','item['||d0||'].status')),
  ('P1 resend leaves next_follow_up',     'null',            zz_get('P1','1 after resend','case.next_follow_up_date')),
  -- a phone call still does everything it did
  ('P1 call sets last_attempt_date',      d0::text,          zz_get('P1','2 after phone call','case.last_attempt_date')),
  ('P1 call adds an attempt',             '2',               zz_get('P1','2 after phone call','case.attempt_count')),
  ('P1 call closes the item',             'done',            zz_get('P1','2 after phone call','item['||d0||'].status')),
  ('P1 call closed_reason',               'effort_trigger',  zz_get('P1','2 after phone call','item['||d0||'].closed_reason')),
  ('P1 call next_follow_up (no_answer +3)',(d0+3)::text,     zz_get('P1','2 after phone call','case.next_follow_up_date')),
  -- payment
  ('P2 payment closes the item',          'done',            zz_get('P2','1 after payment','item['||d0||'].status')),
  ('P2 payment closed_reason',            'payment',         zz_get('P2','1 after payment','item['||d0||'].closed_reason')),
  ('P2 payment closes the case',          'closed',          zz_get('P2','1 after payment','case.status')),
  -- A: carry-forward
  ('P3 carried item done',                'done',            zz_get('P3','1 after carry-forward','item['||(d0-1)||'].status')),
  ('P3 carried item closed_reason',       'carried_forward', zz_get('P3','1 after carry-forward','item['||(d0-1)||'].closed_reason')),
  ('P3 successor open today',             'open',            zz_get('P3','1 after carry-forward','item['||d0||'].status')),
  ('P3 successor has no closed_reason',   'null',            zz_get('P3','1 after carry-forward','item['||d0||'].closed_reason')),
  -- B: three-attempts alert ignores resends
  ('P4 legacy resends not counted',       '2',               zz_get('P4','0 after 2 calls + 3 legacy resends','case.attempt_count')),
  ('P4 no alert at the 3rd call',         '0',               zz_get('P4','1 after 3rd call','alerts.no_contact')),
  ('P4 alert at the 4th call',            '1',               zz_get('P4','2 after 4th call','alerts.no_contact')),
  -- B: worklist repeat reads the last real contact
  ('P5 stored last_attempt_date is the resend', (d0-3)::text, zz_get('P5','0 start','case.last_attempt_date')),
  ('P5 repeat item appears',              'repeat | No contact in 27 days', zz_get('P5','1 worklist d0+7','row')),
  -- legacy classifier
  ('P6 a user resend 1 min before',       'true',  zz_get('P6','classifier','a user resend 1 min before')),
  ('P6 b forced_real send',               'false', zz_get('P6','classifier','b forced_real send')),
  ('P6 c resend 15 min before',           'false', zz_get('P6','classifier','c resend 15 min before')),
  ('P6 d phone after resend',             'false', zz_get('P6','classifier','d phone after resend')),
  -- C, MasterCare, the parts that are not compared to "before" automatically
  ('M2 weekly report closes MC item, effort_trigger', 'effort_trigger', zz_get('M2','1 after weekly report','item['||d0||'].closed_reason')),
  ('M3 MC payment closed_reason',         'payment',         zz_get('M3','1 after payment','item['||d0||'].closed_reason')),
  ('PERF weekly report shown as System',  'System',
     (select key from zz_result where test='PERF' and step='leaderboard' and value like '%statements=%' and value not like '%statements=0%' limit 1)),
  ('PERF sender no longer on leaderboard','0',
     (select count(*)::text from zz_result where test='PERF' and step='leaderboard' and key='Sender Person'));

  -- Screen marking: trigger stamps 'worked', reopening clears it.
  insert into collections_worklist_item (id, work_date, collection_case_id, track, reason, reason_detail, section)
  values ('f0000000-0000-0000-0000-000000000001', d0, 'b0000000-0000-0000-0000-000000000006', 'private_pay', 'post_due', 'x', 'overdue');
  update collections_worklist_item set status='done', completed_at=now(), completed_by='f0000000-0000-0000-0000-0000000000aa'
   where id = 'f0000000-0000-0000-0000-000000000001';
  insert into zz_check select 'screen done stamps worked', 'worked', closed_reason from collections_worklist_item where id='f0000000-0000-0000-0000-000000000001';
  update collections_worklist_item set status='open', completed_at=null, completed_by=null where id = 'f0000000-0000-0000-0000-000000000001';
  insert into zz_check select 'screen reopen clears it', 'null', coalesce(closed_reason,'null') from collections_worklist_item where id='f0000000-0000-0000-0000-000000000001';

  -- Read-time classifier for rows closed before the column existed.
  insert into collections_worklist_item (id, work_date, collection_case_id, track, reason, reason_detail, section, status, completed_at, completed_by, created_at) values
   ('f0000000-0000-0000-0000-000000000002', d0-10, 'b0000000-0000-0000-0000-000000000006','private_pay','post_due','x','overdue','done', '2026-01-02 14:44:00+00', null, '2026-01-01 14:45:00+00'),
   ('f0000000-0000-0000-0000-000000000003', d0-9,  'b0000000-0000-0000-0000-000000000006','private_pay','post_due','x (carried from)','overdue','open', null, null, '2026-01-02 14:44:00+00'),
   ('f0000000-0000-0000-0000-000000000004', d0-8,  'b0000000-0000-0000-0000-000000000006','private_pay','repeat','x','overdue','done', '2026-01-03 18:00:00+00', 'f0000000-0000-0000-0000-0000000000aa', '2026-01-03 14:45:00+00'),
   ('f0000000-0000-0000-0000-000000000005', d0-7,  'b0000000-0000-0000-0000-000000000006','private_pay','repeat','x','overdue','done', '2026-01-04 18:00:00+00', null, '2026-01-04 14:45:00+00');
  insert into zz_check
  select 'legacy classifier '||right(w.id::text,1), x.exp, collections_worklist_item_closed_reason(w)
    from collections_worklist_item w
    join (values ('f0000000-0000-0000-0000-000000000002'::uuid,'carried_forward'),
                 ('f0000000-0000-0000-0000-000000000004'::uuid,'worked'),
                 ('f0000000-0000-0000-0000-000000000005'::uuid,'effort_or_payment')) x(id,exp) on x.id = w.id;

  -- Guards still in place.
  begin
    update collection_effort set notes = 'x' where id = (select id from collection_effort limit 1);
    insert into zz_check values ('collection_effort still append-only (update)', '42501', 'no error');
  exception when others then
    insert into zz_check values ('collection_effort still append-only (update)', '42501', sqlstate);
  end;
  begin
    delete from collection_effort where id = (select id from collection_effort limit 1);
    insert into zz_check values ('collection_effort still append-only (delete)', '42501', 'no error');
  exception when others then
    insert into zz_check values ('collection_effort still append-only (delete)', '42501', sqlstate);
  end;
  begin
    update collections_worklist_item set closed_reason = 'bogus' where id = 'f0000000-0000-0000-0000-000000000001';
    insert into zz_check values ('closed_reason CHECK rejects unknown value', '23514', 'no error');
  exception when others then
    insert into zz_check values ('closed_reason CHECK rejects unknown value', '23514', sqlstate);
  end;
  begin
    update collections_worklist_item set status = 'carried' where id = 'f0000000-0000-0000-0000-000000000001';
    insert into zz_check values ('status values unchanged (no new status)', '23514', 'no error');
  exception when others then
    insert into zz_check values ('status values unchanged (no new status)', '23514', sqlstate);
  end;
  insert into zz_check
  select 'log_collection_effort has exactly one signature', '1', count(*)::text
    from pg_proc where proname = 'log_collection_effort' and pronamespace = 'public'::regnamespace;
  insert into zz_check
  select 'log_collection_effort signature unchanged',
         'p_collection_case_id uuid, p_contact_method text DEFAULT NULL::text, p_outcome text DEFAULT NULL::text, p_amount_collected numeric DEFAULT 0, p_promised_amount numeric DEFAULT NULL::numeric, p_follow_up_date date DEFAULT NULL::date, p_contact_name text DEFAULT NULL::text, p_performed_by text DEFAULT NULL::text, p_invoice_id uuid DEFAULT NULL::uuid, p_notes text DEFAULT NULL::text, p_contact_date date DEFAULT NULL::date, p_dry_run boolean DEFAULT true',
         pg_get_function_arguments('public.log_collection_effort'::regproc);
  insert into zz_check
  select 'log_mastercare_report_as_efforts unchanged (live md5)', '7588cee45c9a03796433df776228f3d3',
         md5(pg_get_functiondef('public.log_mastercare_report_as_efforts()'::regprocedure));
end $$;

do $$
declare r record; n int := 0; bad int := 0;
begin
  for r in select * from zz_check loop
    if r.expected is distinct from r.actual then
      bad := bad + 1;
      raise warning 'FAIL: % — expected %, got %', r.name, r.expected, r.actual;
    else
      n := n + 1;
    end if;
  end loop;
  if bad > 0 then raise exception '% of % checks failed', bad, n + bad; end if;
  raise notice 'collections system efforts: % checks passed', n;
end $$;
