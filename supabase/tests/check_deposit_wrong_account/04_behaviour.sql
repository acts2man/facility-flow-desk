\set ON_ERROR_STOP 1
create temp table r (n serial, ok boolean, what text);
create function pg_temp.ck(b boolean, w text) returns void language sql as $$ insert into r (ok, what) values (coalesce(b, false), w) $$;

-- helper: post a check, record a receipt (as the depositor), return the deposit id
create function pg_temp.deposit(p_ref text, p_llc text, p_amt numeric, p_last4 text, p_rcpt numeric) returns uuid
language plpgsql as $$
declare v_pay uuid := gen_random_uuid(); v_dep uuid; v_path text;
begin
  perform set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000000a2', false);
  insert into public.accounting_payment (id, method, reference_number, llc_id, payment_date, amount, resident_id)
  values (v_pay, 'check', p_ref, p_llc, '2026-12-15', p_amt, '00000000-0000-0000-0000-0000000000c1');
  select deposit_id into v_dep from public.check_deposit_payment where payment_id = v_pay;
  v_path := v_dep::text || '/' || gen_random_uuid()::text || '.png';
  insert into storage.objects (bucket_id, name, owner) values ('check-deposit-receipts', v_path, '00000000-0000-0000-0000-0000000000a2');
  perform public.check_deposit_record(v_dep, v_path, p_last4, p_rcpt, 'C-' || p_ref);
  return v_dep;
end $$;

create function pg_temp.as_user(p text) returns void language sql as $$ select set_config('request.jwt.claim.sub', p, false) $$;

-- ── A. backfill drafted the pre-existing problem (the live 7959 -> 9090 case) ──────────────────────────────────
select pg_temp.ck(count(*) = 1, 'A1 backfill drafted one transfer for the pre-existing problem')
  from public.intercompany_transfer t join public.check_deposit d on d.id = t.check_deposit_id where d.reference_number = '1439115';
select pg_temp.ck(t.from_llc_id = 'LLC-A' and t.to_llc_id = 'LLC-B'
                  and t.from_bank_account_id = '00000000-0000-0000-0000-0000000000b1'
                  and t.to_bank_account_id = '00000000-0000-0000-0000-0000000000b2'
                  and t.amount = 2172.50 and t.invoice_id is null and t.status = 'pending'
                  and t.resident_id = '00000000-0000-0000-0000-0000000000c1'
                  and t.reason_id is not null and t.confirmed_payment_id is null,
                  'A2 transfer: LLC-A ...7959 -> LLC-B ...9090, $2172.50, no invoice, pending, resident + reason set')
  from public.intercompany_transfer t join public.check_deposit d on d.id = t.check_deposit_id where d.reference_number = '1439115';
select pg_temp.ck(k.assigned_to = '00000000-0000-0000-0000-0000000000a3' and k.status = 'pending'
                  and k.due_date = (now() at time zone 'America/Los_Angeles')::date and k.reviewer_id = k.assigned_to
                  and k.title like 'Send bank transfer $2,172.50: Alpha Care LLC ...7959 to Beta Lane LLC ...9090',
                  'A3 send task goes to the operations-token holder, due today: ' || coalesce(k.title, 'none'))
  from public.task k join public.intercompany_transfer t on t.id = k.source_entity_id
  join public.check_deposit d on d.id = t.check_deposit_id
 where k.task_type = 'intercompany_send' and d.reference_number = '1439115';
select pg_temp.ck(not exists (select 1 from public.task where assigned_to = '00000000-0000-0000-0000-0000000000a1'
                                and task_type = 'intercompany_send'), 'A4 the accountant does not get the send task');

-- ── B. full path: problem -> draft -> in transit -> confirmed -> check resolved ─────────────────────────────────
do $$
declare v_dep uuid; v_res jsonb; v_ict uuid; v_send uuid; v_transit uuid; v_err text;
begin
  v_dep := pg_temp.deposit('5001', 'LLC-B', 300, '7959', 300);
  perform pg_temp.ck((select account_match from public.check_deposit where id = v_dep) = false, 'B1 receipt flagged wrong account');
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a4');
  v_res := public.check_deposit_audit(array[v_dep], 'problem', 'Wrong account');
  perform pg_temp.ck((v_res -> 'transfers' -> 0 ->> 'drafted')::boolean, 'B2 audit problem returns drafted=true');
  v_ict := (v_res -> 'transfers' -> 0 ->> 'transfer_id')::uuid;
  select id into v_send from public.task where task_type = 'intercompany_send' and source_entity_id = v_ict;
  perform pg_temp.ck(v_send is not null, 'B3 send task created');

  -- a second problem press on the same check never drafts twice
  perform pg_temp.ck((public.check_deposit_draft_transfer(v_dep) ->> 'reason') = 'already_drafted', 'B4 no second draft for the same check');

  -- manual resolve refused while the transfer is open
  begin
    perform public.check_deposit_audit(array[v_dep], 'resolve', 'fixed');
    v_err := 'none';
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.ck(v_err like 'This check''s transfer to Beta Lane LLC is still waiting to be sent%', 'B5 resolve refused while pending: ' || v_err);

  -- the operations holder cannot just Mark done the send task (signed-in statement)
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a3');
  begin
    set local role authenticated;
    update public.task set status = 'approved' where id = v_send;
    reset role;
    v_err := 'none';
  exception when others then reset role; v_err := sqlstate; end;
  perform pg_temp.ck(v_err = '42501', 'B6 Mark done refused while the transfer is pending: ' || v_err);

  -- she marks it in transit (signed in, as the page does)
  set local role authenticated;
  update public.intercompany_transfer set status = 'in_transit', transfer_started_date = '2026-12-18', expected_by = '2026-12-22'
   where id = v_ict;
  reset role;
  perform pg_temp.ck((select status from public.task where id = v_send) = 'approved', 'B7 send task closes itself on in transit');
  select id into v_transit from public.task where task_type = 'intercompany_in_transit' and source_entity_id = v_ict;
  perform pg_temp.ck((select assigned_to = '00000000-0000-0000-0000-0000000000a1' and due_date = '2026-12-22' and status = 'pending'
                        from public.task where id = v_transit),
                     'B8 accountant gets the check-the-bank task due the expected date');

  -- the depositor cannot re-record once it is in transit
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  begin
    insert into storage.objects (bucket_id, name, owner) values ('check-deposit-receipts', v_dep::text || '/22222222-2222-2222-2222-222222222222.png', '00000000-0000-0000-0000-0000000000a2');
    perform public.check_deposit_record(v_dep, v_dep::text || '/22222222-2222-2222-2222-222222222222.png', '9090', 300);
    v_err := 'none';
  exception when others then v_err := sqlerrm; end;
  perform pg_temp.ck(v_err like 'The transfer for this check is already in transit%', 'B9 re-record refused while in transit: ' || v_err);
  perform pg_temp.ck((select status from public.check_deposit where id = v_dep) = 'problem', 'B10 check still a problem while in transit');

  -- accountant confirms it arrived
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  set local role authenticated;
  update public.intercompany_transfer set status = 'confirmed', confirmed_at = now() where id = v_ict;
  reset role;
  perform pg_temp.ck((select status from public.task where id = v_transit) = 'approved', 'B11 check-the-bank task closes on confirm');
  perform pg_temp.ck((select status = 'approved' and audit_note like 'Resolved automatically%' from public.check_deposit where id = v_dep),
                     'B12 check problem resolved by itself on confirm');
  perform pg_temp.ck((select count(*) from public.check_deposit_event where deposit_id = v_dep
                        and event in ('transfer_drafted', 'transfer_in_transit', 'resolved')) = 3, 'B13 history has drafted / in transit / resolved');
  perform pg_temp.ck(not exists (select 1 from public.accounting_payment where method = 'intercompany'), 'B14 no payment posted anywhere');
end $$;

-- ── C. re-record while pending cancels the draft and its send task ──────────────────────────────────────────────
do $$
declare v_dep uuid; v_res jsonb; v_ict uuid; v_path text;
begin
  v_dep := pg_temp.deposit('5002', 'LLC-B', 125, '7959', 125);
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a4');
  v_res := public.check_deposit_audit(array[v_dep], 'problem', 'Wrong account?');
  v_ict := (v_res -> 'transfers' -> 0 ->> 'transfer_id')::uuid;
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a2');
  v_path := v_dep::text || '/33333333-3333-3333-3333-333333333333.png';
  insert into storage.objects (bucket_id, name, owner) values ('check-deposit-receipts', v_path, '00000000-0000-0000-0000-0000000000a2');
  perform public.check_deposit_record(v_dep, v_path, '9090', 125, 'typo fixed');
  perform pg_temp.ck((select status from public.intercompany_transfer where id = v_ict) = 'canceled', 'C1 pending draft canceled by a new receipt');
  perform pg_temp.ck((select status from public.task where task_type = 'intercompany_send' and source_entity_id = v_ict) = 'cancelled', 'C2 send task cancelled');
  perform pg_temp.ck((select status = 'to_audit' and account_match from public.check_deposit where id = v_dep), 'C3 check back to audit, now matching');
end $$;

-- ── D. cases that must NOT draft ────────────────────────────────────────────────────────────────────────────────
do $$
declare v_dep uuid; v_res jsonb; v_err text;
begin
  v_dep := pg_temp.deposit('5003', 'LLC-B', 80, '0000', 80);             -- account is not ours
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a4');
  v_res := public.check_deposit_audit(array[v_dep], 'problem', 'Unknown account');
  perform pg_temp.ck(v_res -> 'transfers' -> 0 ->> 'reason' = 'unknown_account' and not (v_res -> 'transfers' -> 0 ->> 'drafted')::boolean,
                     'D1 unknown account: nothing drafted');
  -- with nothing drafted, a manual resolve still works
  v_res := public.check_deposit_audit(array[v_dep], 'resolve', 'Called the bank');
  perform pg_temp.ck((select status from public.check_deposit where id = v_dep) = 'approved', 'D2 manual resolve works with no transfer');

  v_dep := pg_temp.deposit('5004', 'LLC-B', 80, '9090', 70);             -- right account, wrong amount
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a4');
  v_res := public.check_deposit_audit(array[v_dep], 'problem', 'Short');
  perform pg_temp.ck(v_res -> 'transfers' -> 0 ->> 'reason' = 'right_account', 'D3 amount-only problem: nothing drafted');

  v_dep := pg_temp.deposit('5005', 'LLC-C', 60, '7959', 60);             -- receiving company has two accounts
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a4');
  v_res := public.check_deposit_audit(array[v_dep], 'problem', 'Wrong account');
  perform pg_temp.ck((v_res -> 'transfers' -> 0 ->> 'drafted')::boolean
                     and (select to_bank_account_id is null from public.intercompany_transfer
                           where id = (v_res -> 'transfers' -> 0 ->> 'transfer_id')::uuid),
                     'D4 two receiving accounts: drafted with the To account left to pick');

  -- canceling a transfer leaves the check a problem and frees manual resolve
  update public.intercompany_transfer set status = 'canceled' where id = (v_res -> 'transfers' -> 0 ->> 'transfer_id')::uuid;
  perform pg_temp.ck((select status from public.task where task_type = 'intercompany_send'
                        and source_entity_id = (v_res -> 'transfers' -> 0 ->> 'transfer_id')::uuid) = 'cancelled', 'D5 cancel closes the send task');
  perform public.check_deposit_audit(array[v_dep], 'resolve', 'Moved by hand');
  perform pg_temp.ck((select status from public.check_deposit where id = v_dep) = 'approved', 'D6 resolve allowed after the transfer is canceled');

  -- approve still works and drafts nothing
  v_dep := pg_temp.deposit('5006', 'LLC-B', 40, '7959', 40);
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a4');
  v_res := public.check_deposit_audit(array[v_dep], 'approve', 'OK anyway');
  perform pg_temp.ck(jsonb_array_length(v_res -> 'transfers') = 0, 'D7 approve-anyway drafts nothing');
end $$;

-- ── E. no operations holder: falls back to the oldest executive director ────────────────────────────────────────
update public.functional_assignment set additional_roles = '[]' where user_email = 'ops@x';
select pg_temp.ck(public.intercompany_send_assignee() = '00000000-0000-0000-0000-0000000000a4', 'E1 fallback to oldest executive_director');
update public.functional_assignment set additional_roles = '["operations"]' where user_email = 'ops@x';

-- ── F. grants ───────────────────────────────────────────────────────────────────────────────────────────────────
select pg_temp.ck(not has_function_privilege('authenticated', 'public.check_deposit_draft_transfer(uuid, uuid)', 'execute')
                  and not has_function_privilege('anon', 'public.check_deposit_draft_transfer(uuid, uuid)', 'execute')
                  and not has_function_privilege('authenticated', 'public.intercompany_send_assignee()', 'execute')
                  and not has_function_privilege('anon', 'public.check_deposit_transfers()', 'execute')
                  and has_function_privilege('authenticated', 'public.check_deposit_transfers()', 'execute'),
                  'F1 internal functions closed; the read is for signed-in only');
do $$ declare v_err text; begin
  perform pg_temp.as_user('00000000-0000-0000-0000-0000000000a1');
  perform pg_temp.ck(jsonb_array_length(public.check_deposit_transfers()) >= 4, 'F2 accountant can read the check transfers');
  update public.functional_assignment set assigned_role = 'caregiver' where user_email = 'acct@x';
  begin perform public.check_deposit_transfers(); v_err := 'none'; exception when others then v_err := sqlstate; end;
  perform pg_temp.ck(v_err = '42501', 'F3 a caregiver is refused');
  update public.functional_assignment set assigned_role = 'accounting_manager' where user_email = 'acct@x';
end $$;

select n, case when ok then 'PASS' else 'FAIL' end as result, what from r order by n;
select count(*) filter (where ok) as passed, count(*) filter (where not ok) as failed from r;
