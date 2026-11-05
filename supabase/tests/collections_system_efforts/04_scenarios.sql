-- Scenarios. Run UNCHANGED in two databases: "before" (live functions only) and
-- "after" (live functions + the migration). Every observation goes into
-- zz_result; the runner diffs the two and 05_assertions.sql checks the after
-- side against fixed expectations. Dates are relative to today in Pacific time
-- (d0), because the effort trigger closes items with work_date <= today PT.
--
-- Cases (P = private pay / non-MasterCare, M = MasterCare):
--   P1  resend, then phone call, on the same case
--   P2  payment in full closes the case and its item
--   P3  carry-forward of an unworked item
--   P4  three-attempts alert with 2 calls + 3 legacy resends on file
--   P5  worklist repeat rule: last call 20 days ago, legacy resend 3 days ago
--   P6  legacy-resend classifier (delivery-log match / forced_real / no log)
--   M1  MasterCare resend, then phone call
--   M2  MasterCare weekly report sent (trg_mc_report_efforts)
--   M3  MasterCare payment in full
--   M4  MasterCare carry-forward on a non-Friday and on a Friday
--   M5  MasterCare worklist build on a Friday

create table if not exists zz_result (
  seq serial, scope text, test text, step text, key text, value text);

-- Snapshot one case: counters, its worklist items, its alerts.
create or replace function zz_snap(p_scope text, p_test text, p_step text, p_case uuid) returns void
language plpgsql as $$
declare c record; w record;
begin
  select * into c from collection_case where id = p_case;
  insert into zz_result(scope,test,step,key,value) values
    (p_scope,p_test,p_step,'case.status',c.status),
    (p_scope,p_test,p_step,'case.last_attempt_date',coalesce(c.last_attempt_date::text,'null')),
    (p_scope,p_test,p_step,'case.last_attempt_method',coalesce(c.last_attempt_method,'null')),
    (p_scope,p_test,p_step,'case.attempt_count',coalesce(c.attempt_count::text,'null')),
    (p_scope,p_test,p_step,'case.next_follow_up_date',coalesce(c.next_follow_up_date::text,'null')),
    (p_scope,p_test,p_step,'alerts.no_contact',
       (select count(*)::text from system_alert where context_key = 'no_contact:'||p_case::text));
  for w in select * from collections_worklist_item where collection_case_id = p_case order by work_date, created_at loop
    insert into zz_result(scope,test,step,key,value) values
      (p_scope,p_test,p_step,'item['||w.work_date||'].status',w.status),
      -- closed_reason does not exist in "before"; read it through jsonb so the
      -- same script runs in both databases. Not compared across them.
      (p_scope,p_test,p_step,'item['||w.work_date||'].closed_reason',
         coalesce(to_jsonb(w)->>'closed_reason','null'));
  end loop;
end $$;

do $$
declare
  d0 date := (now() at time zone 'America/Los_Angeles')::date;
  pp uuid := 'a0000000-0000-0000-0000-000000000001';  -- Private Pay alias
  mc uuid := 'a0000000-0000-0000-0000-000000000002';  -- MasterCare alias
  r  uuid;
  i  int;
begin
  insert into payer_alias (id, alias, canonical, collections_track, grace_period_days) values
    (pp,'Private Pay (Full)','private_pay_full','private_pay',5),
    (mc,'MasterCare Long-Term','mastercare_long_term','mastercare',5);
  insert into collections_cadence (track,label,pre_due_days,post_due_days,repeat_interval_days,contact_floor_days,weekly_report_dow,enabled)
  values ('private_pay','Private Pay','{}','{1,7,14,30}',14,0,null,true),
         ('mastercare','MasterCare','{}','{45}',14,45,5,true);

  -- residents + cases P1..P6, M1..M5 (ids b...0NN, residents c...0NN)
  for i in 1..11 loop
    r := ('c0000000-0000-0000-0000-0000000000'||lpad(i::text,2,'0'))::uuid;
    insert into resident (id, first_name, last_name) values (r, 'Res', 'N'||i);
    insert into collection_case (id, resident_id, llc_id, payer_alias_id, status, balance_due, oldest_due_date, attempt_count)
    values (('b0000000-0000-0000-0000-0000000000'||lpad(i::text,2,'0'))::uuid, r, 'LLC-0001',
            case when i <= 6 then pp else mc end, 'active', 500, d0 - 60, 0);
    insert into accounting_invoice (id, resident_id, payer_alias_id, llc_id, date, due_date, status, balance)
    values (('d0000000-0000-0000-0000-0000000000'||lpad(i::text,2,'0'))::uuid, r,
            case when i <= 6 then pp else mc end, 'LLC-0001', d0 - 90, d0 - 60, 'overdue', 500);
  end loop;
end $$;

-- ── P1: resend, then a phone call ───────────────────────────────────────────
do $$
declare d0 date := (now() at time zone 'America/Los_Angeles')::date;
        c uuid := 'b0000000-0000-0000-0000-000000000001';
begin
  update collection_case set last_attempt_date = d0 - 20, last_attempt_method = 'phone', attempt_count = 1 where id = c;
  insert into collections_worklist_item (work_date, collection_case_id, track, reason, reason_detail, section)
  values (d0, c, 'private_pay', 'repeat', 'No contact in 20 days', 'overdue');
  perform zz_snap('P','P1','0 start',c);
  perform log_collection_effort(c, 'email', 'reminder_resent', 0, null, null, null, 'Tester', null,
                                'Invoice reminder resent: INV-1.', d0, false);
  perform zz_snap('P','P1','1 after resend',c);
  insert into zz_result(scope,test,step,key,value)
    select 'P','P1','1 after resend','effort.outcome_stored', outcome from collection_effort
     where collection_case_id = c order by created_at desc limit 1;
  perform log_collection_effort(c, 'phone', 'no_answer', 0, null, null, null, 'Tester', null, null, d0, false);
  perform zz_snap('P','P1','2 after phone call',c);
end $$;

-- ── P2: a payment in full ───────────────────────────────────────────────────
do $$
declare d0 date := (now() at time zone 'America/Los_Angeles')::date;
        c uuid := 'b0000000-0000-0000-0000-000000000002';
begin
  insert into collections_worklist_item (work_date, collection_case_id, track, reason, reason_detail, section)
  values (d0, c, 'private_pay', 'repeat', 'No contact', 'overdue');
  perform zz_snap('P','P2','0 start',c);
  update accounting_invoice set balance = 0, status = 'paid' where id = 'd0000000-0000-0000-0000-000000000002';
  insert into accounting_payment (invoice_id, payment_date, amount) values ('d0000000-0000-0000-0000-000000000002', d0, 500);
  perform zz_snap('P','P2','1 after payment',c);
end $$;

-- ── P3: the carry-forward (MasterCare M4 items are carried in the same run) ─
do $$
declare d0 date := (now() at time zone 'America/Los_Angeles')::date;
        c uuid := 'b0000000-0000-0000-0000-000000000003';
begin
  insert into collections_worklist_item (work_date, collection_case_id, track, reason, reason_detail, section)
  values (d0 - 1, c, 'private_pay', 'post_due', '30 days past due', 'overdue');
  -- M4: one MasterCare item from the previous day.
  insert into collections_worklist_item (work_date, collection_case_id, track, reason, reason_detail, section)
  values (d0 - 1, 'b0000000-0000-0000-0000-000000000010', 'mastercare', 'post_due', '45 days past due', 'mastercare');
  perform zz_snap('P','P3','0 start',c);
  perform zz_snap('M','M4','0 start','b0000000-0000-0000-0000-000000000010');
  insert into zz_result(scope,test,step,key,value)
    values ('X','P3+M4','1 carry-forward run','result', carry_forward_collections_worklist(d0, false)::text);
  perform zz_snap('P','P3','1 after carry-forward',c);
  perform zz_snap('M','M4','1 after carry-forward','b0000000-0000-0000-0000-000000000010');
end $$;

-- ── P4: three-attempts alert, 2 calls + 3 legacy resends on file ────────────
-- The legacy resends are written the way the dialogs wrote them before:
-- email / other, right after a user-initiated invoice email.
do $$
declare d0 date := (now() at time zone 'America/Los_Angeles')::date;
        c uuid := 'b0000000-0000-0000-0000-000000000004';
        inv uuid := 'd0000000-0000-0000-0000-000000000004';
        k int;
begin
  perform log_collection_effort(c, 'phone', 'no_answer', 0, null, null, null, 'Tester', null, null, d0 - 30, false);
  perform log_collection_effort(c, 'phone', 'no_answer', 0, null, null, null, 'Tester', null, null, d0 - 25, false);
  for k in 1..3 loop
    insert into invoice_delivery_log (invoice_id, sent_at, caller_source, forced_real, error)
      values (inv, now() - interval '1 minute', 'user', false, null);
    perform log_collection_effort(c, 'email', 'other', 0, null, null, null, 'Tester', null,
                                  'Invoice reminder resent: INV-4.', d0 - 20 + k, false);
  end loop;
  perform zz_snap('P','P4','0 after 2 calls + 3 legacy resends',c);
  perform log_collection_effort(c, 'phone', 'no_answer', 0, null, null, null, 'Tester', null, null, d0, false);
  perform zz_snap('P','P4','1 after 3rd call',c);
  perform log_collection_effort(c, 'phone', 'no_answer', 0, null, null, null, 'Tester', null, null, d0, false);
  perform zz_snap('P','P4','2 after 4th call',c);
end $$;

-- ── P5: worklist repeat rule ────────────────────────────────────────────────
-- Last real call 20 days ago; a legacy resend 3 days ago is what the stored
-- last_attempt_date points at. Built for d0 + 7 (next_follow_up_date passed).
do $$
declare d0 date := (now() at time zone 'America/Los_Angeles')::date;
        c uuid := 'b0000000-0000-0000-0000-000000000005';
        inv uuid := 'd0000000-0000-0000-0000-000000000005';
begin
  -- oldest_due must be > 30 days back so the 30-day post_due rung is passed
  update collection_case set oldest_due_date = d0 - 62 where id = c;
  insert into collection_effort (collection_case_id, contact_date, contact_method, outcome, performed_by, created_at)
    values (c, d0 - 20, 'phone', 'no_answer', 'Tester', now() - interval '20 days');
  insert into invoice_delivery_log (invoice_id, sent_at, caller_source, forced_real)
    values (inv, now() - interval '3 days' - interval '2 minutes', 'user', false);
  insert into collection_effort (collection_case_id, contact_date, contact_method, outcome, performed_by, notes, created_at)
    values (c, d0 - 3, 'email', 'other', 'Tester', 'Invoice reminder resent: INV-5.', now() - interval '3 days');
  -- The stored values exactly as the OLD trigger left them on live (the resend
  -- set last_attempt_date). Pinned here so both databases start identical.
  update collection_case set last_attempt_date = d0 - 3, next_follow_up_date = d0 - 1 where id = c;
  perform zz_snap('P','P5','0 start',c);
  perform build_collections_worklist(d0 + 7, true);
  insert into zz_result(scope,test,step,key,value)
    select 'P','P5','1 worklist d0+7','row', coalesce(reason||' | '||reason_detail,'(none)')
      from (select 1) x left join _wl on _wl.collection_case_id = c;
end $$;

-- ── P6: classifier for legacy rows (after-db only; reported, not compared) ──
do $$
declare c uuid := 'b0000000-0000-0000-0000-000000000006';
        inv uuid := 'd0000000-0000-0000-0000-000000000006';
        e1 uuid; e2 uuid; e3 uuid; e4 uuid;
begin
  -- (a) user resend logged 1 minute before -> system
  insert into invoice_delivery_log (invoice_id, sent_at, caller_source, forced_real)
    values (inv, now() - interval '30 days' - interval '1 minute', 'user', false);
  insert into collection_effort (collection_case_id, contact_date, contact_method, outcome, created_at, performed_by)
    values (c, current_date - 30, 'email', 'other', now() - interval '30 days', 'T') returning id into e1;
  -- (b) a forced first send 1 minute before -> not system
  insert into invoice_delivery_log (invoice_id, sent_at, caller_source, forced_real)
    values (inv, now() - interval '20 days' - interval '1 minute', 'user', true);
  insert into collection_effort (collection_case_id, contact_date, contact_method, outcome, created_at, performed_by)
    values (c, current_date - 20, 'email', 'other', now() - interval '20 days', 'T') returning id into e2;
  -- (c) a user resend 15 minutes before (outside 10 min) -> not system
  insert into invoice_delivery_log (invoice_id, sent_at, caller_source, forced_real)
    values (inv, now() - interval '10 days' - interval '15 minutes', 'user', false);
  insert into collection_effort (collection_case_id, contact_date, contact_method, outcome, created_at, performed_by)
    values (c, current_date - 10, 'email', 'other', now() - interval '10 days', 'T') returning id into e3;
  -- (d) a phone call right after a resend -> not system (only email/other is)
  insert into collection_effort (collection_case_id, contact_date, contact_method, outcome, created_at, performed_by)
    values (c, current_date - 30, 'phone', 'no_answer', now() - interval '30 days', 'T') returning id into e4;
  -- Rows are written in both databases (so later totals match); only the
  -- after database has the classifier.
  if to_regprocedure('public.collection_effort_is_system(public.collection_effort)') is null then return; end if;
  insert into zz_result(scope,test,step,key,value)
  select 'P','P6','classifier', x.k, collection_effort_is_system(e)::text
    from (values ('a user resend 1 min before',e1),('b forced_real send',e2),
                 ('c resend 15 min before',e3),('d phone after resend',e4)) x(k,id)
    join collection_effort e on e.id = x.id;
end $$;

-- ── M1: MasterCare resend, then phone call ──────────────────────────────────
do $$
declare d0 date := (now() at time zone 'America/Los_Angeles')::date;
        c uuid := 'b0000000-0000-0000-0000-000000000007';
begin
  update collection_case set last_attempt_date = d0 - 20, attempt_count = 1 where id = c;
  insert into collections_worklist_item (work_date, collection_case_id, track, reason, reason_detail, section)
  values (d0, c, 'mastercare', 'repeat', 'No contact in 20 days', 'mastercare');
  perform zz_snap('M','M1','0 start',c);
  perform log_collection_effort(c, 'email', 'reminder_resent', 0, null, null, null, 'Tester', null,
                                'Invoice reminder resent: INV-7.', d0, false);
  perform zz_snap('M','M1','1 after resend',c);
  perform log_collection_effort(c, 'phone', 'no_answer', 0, null, null, null, 'Tester', null, null, d0, false);
  perform zz_snap('M','M1','2 after phone call',c);
end $$;

-- ── M2: MasterCare weekly report sent ───────────────────────────────────────
do $$
declare d0 date := (now() at time zone 'America/Los_Angeles')::date;
        c uuid := 'b0000000-0000-0000-0000-000000000008';
        dsp uuid := 'e0000000-0000-0000-0000-000000000001';
begin
  update collection_case set last_attempt_date = d0 - 7, attempt_count = 4 where id = c;
  insert into collections_worklist_item (work_date, collection_case_id, track, reason, reason_detail, section)
  values (d0, c, 'mastercare', 'post_due', '45 days past due', 'mastercare');
  perform zz_snap('M','M2','0 start',c);
  insert into mastercare_report_dispatch (id, week_of, status, total_owing, sent_by_name, recipient_email, sent_at)
  values (dsp, d0, 'staged', 1234, 'Sender Person', 'billing@mastercareplan.com', now());
  update mastercare_report_dispatch set status = 'sent' where id = dsp;
  perform zz_snap('M','M2','1 after weekly report',c);
  insert into zz_result(scope,test,step,key,value)
    select 'M','M2','1 after weekly report','efforts.statement_sent(all MC cases)', count(*)::text
      from collection_effort where outcome = 'statement_sent';
  insert into zz_result(scope,test,step,key,value)
    select 'M','M2','1 after weekly report','dispatch.notes', notes from mastercare_report_dispatch where id = dsp;
end $$;

-- ── M3: MasterCare payment in full ──────────────────────────────────────────
do $$
declare d0 date := (now() at time zone 'America/Los_Angeles')::date;
        c uuid := 'b0000000-0000-0000-0000-000000000009';
begin
  insert into collections_worklist_item (work_date, collection_case_id, track, reason, reason_detail, section)
  values (d0, c, 'mastercare', 'post_due', '45 days past due', 'mastercare');
  perform zz_snap('M','M3','0 start',c);
  update accounting_invoice set balance = 0, status = 'paid' where id = 'd0000000-0000-0000-0000-000000000009';
  insert into accounting_payment (invoice_id, payment_date, amount) values ('d0000000-0000-0000-0000-000000000009', d0, 500);
  perform zz_snap('M','M3','1 after payment',c);
end $$;

-- ── M5: MasterCare worklist build on the next Friday ────────────────────────
do $$
declare d0 date := (now() at time zone 'America/Los_Angeles')::date;
        fri date;
        c uuid := 'b0000000-0000-0000-0000-000000000011';
begin
  fri := d0 + ((5 - extract(dow from d0)::int + 7) % 7);
  if fri = d0 then fri := d0 + 7; end if;
  -- 70 days past due on that Friday, last contact (a statement) 14 days before it
  update collection_case set oldest_due_date = fri - 70, last_attempt_date = fri - 14 where id = c;
  insert into collection_effort (collection_case_id, contact_date, contact_method, outcome, performed_by, created_at)
    values (c, fri - 14, 'email', 'statement_sent', 'Sender Person', now());
  perform zz_snap('M','M5','0 start',c);
  perform build_collections_worklist(fri, true);
  insert into zz_result(scope,test,step,key,value)
    select 'M','M5','1 worklist next Friday', 'case '||right(coalesce(_wl.collection_case_id::text,'batch'),2),
           _wl.section||' | '||_wl.reason||' | '||_wl.reason_detail
      from _wl where _wl.track = 'mastercare' order by 4, 5;
end $$;

-- ── Performance leaderboard over everything above ──────────────────────────
insert into zz_result(scope,test,step,key,value)
select 'X','PERF','leaderboard', l->>'person',
       'efforts='||(l->>'efforts')||' statements='||(l->>'statements')||' calls='||(l->>'calls')
  from jsonb_array_elements(get_collections_performance(
         (now() at time zone 'America/Los_Angeles')::date - 60,
         (now() at time zone 'America/Los_Angeles')::date + 30)->'leaderboard') l;
insert into zz_result(scope,test,step,key,value)
select 'X','PERF','totals', k, v
  from jsonb_each_text(get_collections_performance(
         (now() at time zone 'America/Los_Angeles')::date - 60,
         (now() at time zone 'America/Los_Angeles')::date + 30) - 'leaderboard') as t(k,v);
