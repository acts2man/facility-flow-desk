-- Behaviour of 20260930115508_sync_has_matched_payments.sql.
\set ON_ERROR_STOP on

create or replace function pg_temp.flag(p text) returns boolean language sql as
  $$ select has_matched_payments from public.bank_transaction where id = ('00000000-0000-0000-0000-0000000000' || p)::uuid $$;
create or replace function pg_temp.expect(label text, got boolean, want boolean) returns void language plpgsql as $$
begin
  if got is distinct from want then
    raise exception 'FAIL: % — got %, want %', label, got, want;
  end if;
  raise notice 'ok: %', label;
end $$;

-- 0. The migration rebuilt nothing: pre-existing (drifted) values are as seeded.
select pg_temp.expect('d5 existing TRUE untouched', pg_temp.flag('d5'), true);
select pg_temp.expect('d6 existing FALSE untouched (not rebuilt)', pg_temp.flag('d6'), false);
select pg_temp.expect('d7 existing TRUE untouched (not rebuilt)', pg_temp.flag('d7'), true);

-- 1. bank_payment_match INSERT / DELETE.
insert into public.bank_payment_match (bank_transaction_id, payment_id)
  values ('00000000-0000-0000-0000-0000000000d1', gen_random_uuid());
select pg_temp.expect('bpm insert sets flag', pg_temp.flag('d1'), true);
delete from public.bank_payment_match where bank_transaction_id = '00000000-0000-0000-0000-0000000000d1';
select pg_temp.expect('bpm delete clears flag', pg_temp.flag('d1'), false);

-- 2. accounting_payment link / soft-void / unlink.
insert into public.accounting_payment (id, bank_transaction_id)
  values ('00000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000d2');
select pg_temp.expect('payment link sets flag', pg_temp.flag('d2'), true);
update public.accounting_payment set is_soft_deleted = true where id = '00000000-0000-0000-0000-0000000000a2';
select pg_temp.expect('payment soft-void clears flag', pg_temp.flag('d2'), false);
update public.accounting_payment set is_soft_deleted = false where id = '00000000-0000-0000-0000-0000000000a2';
select pg_temp.expect('payment un-void sets flag', pg_temp.flag('d2'), true);
-- Moving a payment to another deposit recomputes BOTH.
update public.accounting_payment set bank_transaction_id = '00000000-0000-0000-0000-0000000000d3'
 where id = '00000000-0000-0000-0000-0000000000a2';
select pg_temp.expect('moved payment: old deposit cleared', pg_temp.flag('d2'), false);
select pg_temp.expect('moved payment: new deposit set', pg_temp.flag('d3'), true);
update public.accounting_payment set bank_transaction_id = null where id = '00000000-0000-0000-0000-0000000000a2';
select pg_temp.expect('payment unlink clears flag', pg_temp.flag('d3'), false);

-- 3. pni_transaction link / void / delete.
insert into public.pni_transaction (id, bank_transaction_id)
  values ('00000000-0000-0000-0000-0000000000b4', '00000000-0000-0000-0000-0000000000d4');
select pg_temp.expect('pni link sets flag', pg_temp.flag('d4'), true);
update public.pni_transaction set voided_at = now() where id = '00000000-0000-0000-0000-0000000000b4';
select pg_temp.expect('pni void clears flag', pg_temp.flag('d4'), false);
update public.pni_transaction set voided_at = null where id = '00000000-0000-0000-0000-0000000000b4';
delete from public.pni_transaction where id = '00000000-0000-0000-0000-0000000000b4';
select pg_temp.expect('pni delete clears flag', pg_temp.flag('d4'), false);

-- 4. Several link kinds: removing ONE keeps the flag while another survives.
--    (A bank_payment_match-only trigger would get this wrong for d5.)
insert into public.bank_payment_match (bank_transaction_id, payment_id)
  values ('00000000-0000-0000-0000-0000000000d5', '00000000-0000-0000-0000-0000000000a5');
delete from public.bank_payment_match where bank_transaction_id = '00000000-0000-0000-0000-0000000000d5';
select pg_temp.expect('d5 keeps flag: accounting_payment link survives bpm delete', pg_temp.flag('d5'), true);

-- 5. Hand-set flag is overridden with the truth.
update public.bank_transaction set has_matched_payments = true where id = '00000000-0000-0000-0000-0000000000d1';
select pg_temp.expect('hand-set TRUE with no link is refused', pg_temp.flag('d1'), false);
update public.bank_transaction set has_matched_payments = false where id = '00000000-0000-0000-0000-0000000000d5';
select pg_temp.expect('hand-set FALSE with a live link is refused', pg_temp.flag('d5'), true);

-- 6. Unrelated updates do not touch the flag (d6/d7 stay as seeded).
update public.bank_transaction set status = status where id in
  ('00000000-0000-0000-0000-0000000000d6', '00000000-0000-0000-0000-0000000000d7');
select pg_temp.expect('d6 unrelated update leaves flag', pg_temp.flag('d6'), false);
select pg_temp.expect('d7 unrelated update leaves flag', pg_temp.flag('d7'), true);

-- 7. The reconcile-RPC write order (link payments, THEN set flag+status) ends TRUE;
--    the unreconcile order (unlink, THEN clear flag) ends FALSE.
update public.accounting_payment set bank_transaction_id = '00000000-0000-0000-0000-0000000000d1'
 where id = '00000000-0000-0000-0000-0000000000a2';
update public.bank_transaction set status = 'reconciled', has_matched_payments = true
 where id = '00000000-0000-0000-0000-0000000000d1';
select pg_temp.expect('reconcile order ends TRUE', pg_temp.flag('d1'), true);
update public.accounting_payment set bank_transaction_id = null where bank_transaction_id = '00000000-0000-0000-0000-0000000000d1';
update public.bank_transaction set status = 'pending_coding', has_matched_payments = false
 where id = '00000000-0000-0000-0000-0000000000d1';
select pg_temp.expect('unreconcile order ends FALSE', pg_temp.flag('d1'), false);

\echo 'all matched-flag proofs passed'
