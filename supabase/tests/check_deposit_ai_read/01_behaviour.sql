-- Check Deposits AI read (migration 20261222093700): behaviour on a throwaway cluster. Reuses the wrong-account fixture.
\set ON_ERROR_STOP 1
create temp table r (n serial, ok boolean, what text);
create function pg_temp.ck(b boolean, w text) returns void language sql as $$ insert into r (ok, what) values (coalesce(b, false), w) $$;
create function pg_temp.as_user(p text) returns void language sql as $$ select set_config('request.jwt.claim.sub', p, false) $$;

-- a check waiting for deposit, and a photo the depositor (a2) uploaded under it
create function pg_temp.post(p_ref text, p_amt numeric) returns uuid language plpgsql as $$
declare v_pay uuid := gen_random_uuid(); v_dep uuid;
begin
  insert into public.accounting_payment (id, method, reference_number, llc_id, payment_date, amount, resident_id)
  values (v_pay, 'check', p_ref, 'LLC-A', '2026-12-15', p_amt, '00000000-0000-0000-0000-0000000000c1');
  select deposit_id into v_dep from public.check_deposit_payment where payment_id = v_pay;
  return v_dep;
end $$;
create function pg_temp.photo(p_dep uuid, p_owner uuid) returns text language plpgsql as $$
declare v_path text := p_dep::text || '/' || gen_random_uuid()::text || '.jpg';
begin
  insert into storage.objects (bucket_id, name, owner) values ('check-deposit-receipts', v_path, p_owner);
  return v_path;
end $$;
-- start as a2, finish (service) with the given values; returns the path
create function pg_temp.ai(p_dep uuid, p_last4 text, p_amt numeric, p_conf text, p_confidence text) returns text
language plpgsql as $$
declare v_path text := pg_temp.photo(p_dep, '00000000-0000-0000-0000-0000000000a2'); v jsonb;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  v := public.check_deposit_receipt_read_start(p_dep, v_path);
  perform public.check_deposit_receipt_read_finish((v ->> 'read_id')::uuid, true, p_last4, p_amt, '2026-12-21', p_conf, p_confidence);
  return v_path;
end $$;

insert into public.user_profile (id, email, is_active) values ('00000000-0000-0000-0000-0000000000a9', 'cg@x', true);
insert into public.functional_assignment values ('cg@x', 'caregiver', '[]');

-- ── A. starting a read ──────────────────────────────────────────────────────────────────────────────────────────
do $$ declare d uuid := pg_temp.post('5001', 100); p text; v jsonb; e text;
begin
  p := pg_temp.photo(d, '00000000-0000-0000-0000-0000000000a2');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  v := public.check_deposit_receipt_read_start(d, p);
  perform pg_temp.ck((v ->> 'ok')::boolean and exists (select 1 from public.check_deposit_receipt_read x
                      where x.id = (v ->> 'read_id')::uuid and x.status = 'pending' and x.requested_by = '00000000-0000-0000-0000-0000000000a2'),
                     'A1 depositor starts a read of her own photo: pending row');
  -- someone else's photo
  p := pg_temp.photo(d, '00000000-0000-0000-0000-0000000000a1');
  begin perform public.check_deposit_receipt_read_start(d, p); e := 'none'; exception when others then e := sqlerrm; end;
  perform pg_temp.ck(e like '%not found%', 'A2 a photo uploaded by another login is refused: ' || e);
  -- bad path / path under another deposit
  begin perform public.check_deposit_receipt_read_start(d, 'x/../' || p); e := 'none'; exception when others then e := sqlerrm; end;
  perform pg_temp.ck(e like '%not stored under this check%', 'A3 a path outside the deposit is refused');
  begin perform public.check_deposit_receipt_read_start(d, d::text || '/' || gen_random_uuid() || '.pdf'); e := 'none';
  exception when others then e := sqlerrm; end;
  perform pg_temp.ck(e like '%not stored under this check%', 'A4 a pdf is refused');
  -- caregiver
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a9');
  begin perform public.check_deposit_receipt_read_start(d, p); e := 'none'; exception when others then e := sqlstate; end;
  perform pg_temp.ck(e = '42501', 'A5 a caregiver is refused (42501)');
  -- signed out
  perform set_config('request.jwt.claim.sub', '', false);
  begin perform public.check_deposit_receipt_read_start(d, p); e := 'none'; exception when others then e := sqlstate; end;
  perform pg_temp.ck(e = '42501', 'A6 signed out is refused (42501)');
end $$;

-- ── B. finish ───────────────────────────────────────────────────────────────────────────────────────────────────
do $$ declare d uuid := pg_temp.post('5002', 100); p text; v jsonb; x record; f jsonb;
begin
  p := pg_temp.photo(d, '00000000-0000-0000-0000-0000000000a2');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  v := public.check_deposit_receipt_read_start(d, p);
  f := public.check_deposit_receipt_read_finish((v ->> 'read_id')::uuid, true, 'xx7959', 100.004, '2026-12-21', ' C-1 ', 'weird');
  select * into x from public.check_deposit_receipt_read where id = (v ->> 'read_id')::uuid;
  perform pg_temp.ck((f ->> 'ok')::boolean and x.status = 'ok' and x.read_last4 = '7959' and x.read_amount = 100.00
                     and x.read_confirmation = 'C-1' and x.read_confidence = 'low',
                     'B1 finish cleans the values; an unknown confidence becomes low');
  f := public.check_deposit_receipt_read_finish((v ->> 'read_id')::uuid, false, null, null, null, null, null, 'x');
  perform pg_temp.ck(not (f ->> 'ok')::boolean and (select status from public.check_deposit_receipt_read where id = x.id) = 'ok',
                     'B2 a finished read cannot be overwritten');
end $$;

-- ── C. record + audit with the AI read ──────────────────────────────────────────────────────────────────────────
do $$ declare d uuid; p text; e text; v jsonb;
begin
  -- C1 photo agrees with what was typed: approve without a note
  d := pg_temp.post('5101', 100); p := pg_temp.ai(d, '7959', 100, 'C-5101', 'high');
  perform public.check_deposit_record(d, p, '7959', 100, 'c5101');
  perform pg_temp.ck(not public.check_deposit_ai_mismatch(d), 'C1 agreeing read: no mismatch (confirmation case/punctuation ignored)');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a4');
  v := public.check_deposit_audit(array[d], 'approve');
  perform pg_temp.ck((select status from public.check_deposit where id = d) = 'approved', 'C2 matching item approves with no note');

  -- C3 photo says another account than typed: approve without a note is refused, with a note works
  d := pg_temp.post('5102', 100); p := pg_temp.ai(d, '9090', 100, null, 'medium');
  perform public.check_deposit_record(d, p, '7959', 100, null);
  perform pg_temp.ck(public.check_deposit_ai_mismatch(d), 'C3 photo last 4 differs from typed: mismatch');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a4');
  begin perform public.check_deposit_audit(array[d], 'approve'); e := 'none'; exception when others then e := sqlerrm; end;
  perform pg_temp.ck(e like '%does not match%', 'C4 approve without a note refused: ' || e);
  perform public.check_deposit_audit(array[d], 'approve', 'Checked the bank: 7959 is right');
  perform pg_temp.ck((select status from public.check_deposit where id = d) = 'approved', 'C5 approve with a note works');

  -- C6 amount differs
  d := pg_temp.post('5103', 100); p := pg_temp.ai(d, '7959', 10, null, 'high');
  perform public.check_deposit_record(d, p, '7959', 100, null);
  perform pg_temp.ck(public.check_deposit_ai_mismatch(d), 'C6 photo amount differs: mismatch');

  -- C7 confirmation differs; blank typed confirmation is not compared
  d := pg_temp.post('5104', 100); p := pg_temp.ai(d, '7959', 100, 'AAA', 'high');
  perform public.check_deposit_record(d, p, '7959', 100, 'BBB');
  perform pg_temp.ck(public.check_deposit_ai_mismatch(d), 'C7 confirmation differs: mismatch');
  d := pg_temp.post('5105', 100); p := pg_temp.ai(d, '7959', 100, 'AAA', 'high');
  perform public.check_deposit_record(d, p, '7959', 100, null);
  perform pg_temp.ck(not public.check_deposit_ai_mismatch(d), 'C8 blank typed confirmation not compared');

  -- C9 low confidence never flags
  d := pg_temp.post('5106', 100); p := pg_temp.ai(d, '1234', 5, null, 'low');
  perform public.check_deposit_record(d, p, '7959', 100, null);
  perform pg_temp.ck(not public.check_deposit_ai_mismatch(d), 'C9 low-confidence read never flags');

  -- C10 a read of an OLDER photo is ignored
  d := pg_temp.post('5107', 100); p := pg_temp.ai(d, '1234', 5, null, 'high');
  p := pg_temp.photo(d, '00000000-0000-0000-0000-0000000000a2');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.check_deposit_record(d, p, '7959', 100, null);
  perform pg_temp.ck(not public.check_deposit_ai_mismatch(d), 'C10 a read of a different photo is ignored');

  -- C11 no read at all: audit as before
  d := pg_temp.post('5108', 100); p := pg_temp.photo(d, '00000000-0000-0000-0000-0000000000a2');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.check_deposit_record(d, p, '7959', 100, null);
  perform pg_temp.ck(not public.check_deposit_ai_mismatch(d), 'C11 no AI read: nothing changes');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a4');
  perform public.check_deposit_audit(array[d], 'approve');
  perform pg_temp.ck((select status from public.check_deposit where id = d) = 'approved', 'C12 no read: approves as before');

  -- C13 the existing wrong-amount rule is unchanged
  d := pg_temp.post('5109', 100); p := pg_temp.photo(d, '00000000-0000-0000-0000-0000000000a2');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  perform public.check_deposit_record(d, p, '7959', 90, null);
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a4');
  begin perform public.check_deposit_audit(array[d], 'approve'); e := 'none'; exception when others then e := sqlerrm; end;
  perform pg_temp.ck(e like '%does not match%', 'C13 wrong amount still needs a note (unchanged)');

  -- C14 once recorded, a new read cannot be started
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  begin perform public.check_deposit_receipt_read_start(d, p); e := 'none'; exception when others then e := sqlerrm; end;
  perform pg_temp.ck(e like '%already recorded%', 'C14 no new read after the deposit is recorded');

  -- C15 a newer LOW read of the same photo does not hide an older clear mismatch, and the audit tab shows the same read
  d := pg_temp.post('5110', 100); p := pg_temp.ai(d, '1234', 100, null, 'high');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  v := public.check_deposit_receipt_read_start(d, p);
  perform public.check_deposit_receipt_read_finish((v ->> 'read_id')::uuid, true, '7959', 100, '2026-12-21', null, 'low');
  perform public.check_deposit_record(d, p, '7959', 100, null);
  perform pg_temp.ck(public.check_deposit_ai_mismatch(d), 'C15 newer low read ignored: older clear mismatch still flags');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  v := public.check_deposit_receipt_reads(array[d]);
  perform pg_temp.ck(jsonb_array_length(v) = 1 and v -> 0 ->> 'last4' = '1234',
                     'C16 audit tab shows the same (clear) read the flag uses, not the newer low one');

  -- C17 a punctuation-only confirmation is not compared
  d := pg_temp.post('5111', 100); p := pg_temp.ai(d, '7959', 100, 'AAA', 'high');
  perform public.check_deposit_record(d, p, '7959', 100, '--');
  perform pg_temp.ck(not public.check_deposit_ai_mismatch(d), 'C17 punctuation-only typed confirmation not compared');
end $$;

-- ── D. the audit-tab read ───────────────────────────────────────────────────────────────────────────────────────
do $$ declare ids uuid[]; v jsonb; e text;
begin
  select array_agg(id) into ids from public.check_deposit where reference_number in ('5102', '5107', '5108');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  v := public.check_deposit_receipt_reads(ids);
  perform pg_temp.ck(jsonb_array_length(v) = 1 and v -> 0 ->> 'last4' = '9090',
                     'D1 only reads of each deposit''s saved photo come back (5102 yes, 5107 old photo no, 5108 none)');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a9');
  begin perform public.check_deposit_receipt_reads(ids); e := 'none'; exception when others then e := sqlstate; end;
  perform pg_temp.ck(e = '42501', 'D2 a caregiver is refused');
end $$;

-- ── E. cost limit: 10 per deposit per day ───────────────────────────────────────────────────────────────────────
do $$ declare d uuid := pg_temp.post('5201', 100); p text; v jsonb; i int;
begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  for i in 1..10 loop
    p := pg_temp.photo(d, '00000000-0000-0000-0000-0000000000a2');
    v := public.check_deposit_receipt_read_start(d, p);
  end loop;
  perform pg_temp.ck((v ->> 'ok')::boolean, 'E1 the 10th read of one deposit is allowed');
  p := pg_temp.photo(d, '00000000-0000-0000-0000-0000000000a2');
  v := public.check_deposit_receipt_read_start(d, p);
  perform pg_temp.ck(v ->> 'reason' = 'rate_limited' and (select count(*) from public.check_deposit_receipt_read where deposit_id = d) = 10,
                     'E2 the 11th is refused and writes nothing');
end $$;

-- ── F. grants ───────────────────────────────────────────────────────────────────────────────────────────────────
select pg_temp.ck(not has_table_privilege('authenticated', 'public.check_deposit_receipt_read', 'select')
                  and not has_table_privilege('anon', 'public.check_deposit_receipt_read', 'select')
                  and not has_table_privilege('authenticated', 'public.check_deposit_receipt_read', 'insert')
                  and not has_function_privilege('authenticated', 'public.check_deposit_receipt_read_finish(uuid,boolean,text,numeric,date,text,text,text)', 'execute')
                  and not has_function_privilege('anon', 'public.check_deposit_receipt_read_finish(uuid,boolean,text,numeric,date,text,text,text)', 'execute')
                  and has_function_privilege('service_role', 'public.check_deposit_receipt_read_finish(uuid,boolean,text,numeric,date,text,text,text)', 'execute')
                  and not has_function_privilege('authenticated', 'public.check_deposit_ai_mismatch(uuid)', 'execute')
                  and not has_function_privilege('anon', 'public.check_deposit_receipt_read_start(uuid,text)', 'execute')
                  and has_function_privilege('authenticated', 'public.check_deposit_receipt_read_start(uuid,text)', 'execute')
                  and not has_function_privilege('anon', 'public.check_deposit_receipt_reads(uuid[])', 'execute')
                  and has_function_privilege('authenticated', 'public.check_deposit_receipt_reads(uuid[])', 'execute'),
                  'F1 table closed; finish and mismatch not for signed-in or anon; start and reads signed-in only');
select pg_temp.ck(not exists (select 1 from pg_policies where tablename = 'check_deposit_receipt_read')
                  and (select relrowsecurity from pg_class where relname = 'check_deposit_receipt_read'),
                  'F2 row security on, no policy');

select n, case when ok then 'PASS' else 'FAIL' end as result, what from r order by n;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from r;
