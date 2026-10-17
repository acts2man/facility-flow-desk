-- Phase 4 protections (owner decision 2026-10-16): only the payout functions
-- link/unlink rides; void/restore keeps payment, check and rides together;
-- no deletes or amount edits on a live ride payout; PNI description and payout
-- memo name the same payee. Hand-typed payments keep their old behaviour.
-- Runs after 05.
\set ON_ERROR_STOP on

create or replace function pg_temp.check(label text, ok boolean) returns void language plpgsql as $$
begin
  if ok is not true then raise exception 'FAIL: %', label; end if;
  raise notice 'ok: %', label;
end $$;
create or replace function pg_temp.refused(label text, stmt text, pattern text) returns void language plpgsql as $$
begin
  begin
    execute stmt;
  exception when others then
    if sqlerrm !~* pattern then raise exception 'FAIL: % — refused with the wrong message: %', label, sqlerrm; end if;
    raise notice 'ok: refused — % (%)', label, sqlerrm;
    return;
  end;
  raise exception 'FAIL: % — was allowed', label;
end $$;
create or replace function pg_temp.pay(ids uuid[], amt numeric, ref text, vendor uuid default '00000000-0000-0000-0000-00000000a001')
returns jsonb language sql as $$
  select record_transport_payout('LLC-0002', vendor, ids, '2026-10-26', amt, 'ach', ref, null, null, null, null, false)
$$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000004a1', false);
select set_config('test.can_run_payout', 'on', false);

-- Ann (Elm, LLC-0002): F1/F2 Gina LLC-paid ($100 each), F3 Compass backbilled.
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, who_pays, resident_pay_method)
select v.id::uuid, '00000000-0000-0000-0000-0000000002e1', v.d::date, 'medical', d.id, v.who, v.how
  from (values ('00000000-0000-0000-0000-00000000f601', '2026-10-13', 'gina_walker', 'llc', null),
               ('00000000-0000-0000-0000-00000000f602', '2026-10-14', 'gina_walker', 'llc', null),
               ('00000000-0000-0000-0000-00000000f603', '2026-10-15', 'compass', 'resident_rp', 'backbill')) v(id, d, k, who, how)
  join transport_driver d on d.driver_key = v.k;

-- ── 1. nobody links or unlinks a ride directly ──
create temp table hand_cp as
  select gen_random_uuid() id;
insert into contractor_payment (id, vendor_id, llc_id, pay_date, net_amount, payment_type, status)
  select id, '00000000-0000-0000-0000-00000000a001', 'LLC-0002', '2026-10-20', 100, 'contractor_payout', 'recorded' from hand_cp;
select pg_temp.refused('direct update marks a ride paid',
  format($q$update resident_transportation set contractor_payment_id = %L where id = '00000000-0000-0000-0000-00000000f601'$q$, (select id from hand_cp)),
  'only by recording or voiding');
select pg_temp.refused('direct insert of a paid ride',
  format($q$insert into resident_transportation (resident_id, appointment_date, appointment_category, contractor_payment_id) values ('00000000-0000-0000-0000-0000000002e1', '2026-10-24', 'medical', %L)$q$, (select id from hand_cp)),
  'only by recording or voiding');
select pg_temp.refused('direct insert of a ride payout with ride ids',
  $q$insert into contractor_payment (vendor_id, llc_id, pay_date, net_amount, payment_type, status, transport_ride_ids)
     values ('00000000-0000-0000-0000-00000000a001', 'LLC-0002', '2026-10-20', 100, 'transportation', 'voided', array['00000000-0000-0000-0000-00000000f601']::uuid[])$q$,
  'only by record_transport_payout');

create temp table p1 as select pg_temp.pay(array['00000000-0000-0000-0000-00000000f601', '00000000-0000-0000-0000-00000000f602']::uuid[], 200, 'P6-A') r;
create temp table ids as select (r->>'contractor_payment_id')::uuid cp, (r->>'check_register_id')::uuid cr from p1;
select pg_temp.check('payout recorded, carries its ride ids, names the payee',
  (select (r->>'ok')::boolean and r->>'payee_name' = 'Gina Walker' from p1)
  and (select transport_ride_ids @> array['00000000-0000-0000-0000-00000000f601', '00000000-0000-0000-0000-00000000f602']::uuid[]
              and array_length(transport_ride_ids, 1) = 2 from contractor_payment where id = (select cp from ids))
  and (select bool_and(payout_status = 'paid') from resident_transportation where id in ('00000000-0000-0000-0000-00000000f601', '00000000-0000-0000-0000-00000000f602')));
select pg_temp.check('the link flag is closed again after the payout',
  coalesce(current_setting('app.transport_payout_link', true), '') <> 'on');
select pg_temp.refused('direct unlink of a paid ride',
  $q$update resident_transportation set contractor_payment_id = null where id = '00000000-0000-0000-0000-00000000f601'$q$,
  'only by recording or voiding');
-- Refused by this guard, or (once 20261017050259 is on main) earlier by the
-- paid-ride price lock; either message is a refusal.
select pg_temp.refused('unlink + change payer in one statement (the review''s double-pay path)',
  $q$update resident_transportation set contractor_payment_id = null, who_pays = 'resident_rp', resident_pay_method = 'backbill' where id = '00000000-0000-0000-0000-00000000f601'$q$,
  'only by recording or voiding|already recorded');
-- Driver relinked to another vendor: a paid ride keeps the payee it was paid to.
update transport_driver set vendor_id = '00000000-0000-0000-0000-00000000a003' where driver_key = 'gina_walker';
update resident_transportation set notes = 'touch' where id = '00000000-0000-0000-0000-00000000f601';
select pg_temp.check('relinked driver: editing a paid ride keeps its payee (Gina)',
  (select vendor_id = '00000000-0000-0000-0000-00000000a001' and notes = 'touch' from resident_transportation where id = '00000000-0000-0000-0000-00000000f601'));
update transport_driver set vendor_id = '00000000-0000-0000-0000-00000000a001' where driver_key = 'gina_walker';

-- ── 2. no amount / payee / coding edits on a live ride payout or its check ──
select pg_temp.refused('edit payout amount', format($q$update contractor_payment set net_amount = 999 where id = %L$q$, (select cp from ids)), 'can''t be edited');
select pg_temp.refused('edit payout payee', format($q$update contractor_payment set vendor_id = '00000000-0000-0000-0000-00000000a003' where id = %L$q$, (select cp from ids)), 'can''t be edited');
select pg_temp.refused('edit check amount', format($q$update check_register set amount = 555 where id = %L$q$, (select cr from ids)), 'can''t be edited');
select pg_temp.refused('edit check coding', format($q$update check_register set allocations = '[]'::jsonb where id = %L$q$, (select cr from ids)), 'can''t be edited');
update check_register set memo = memo || ' (memo edit ok)', check_number = 'P6-A2' where id = (select cr from ids);
select pg_temp.check('memo and check-number edits still allowed',
  (select memo like '%(memo edit ok)' and check_number = 'P6-A2' from check_register where id = (select cr from ids)));
-- The Check Register edit dialog re-sends the lines with extra keys and
-- category_id = the first line's category: not a change.
update check_register c
   set allocations = (select jsonb_agg(e || jsonb_build_object('staff_id', null, 'notes', '') order by e->>'expense_category_id' desc)
                        from jsonb_array_elements(c.allocations) e),
       category_id = (select (e->>'expense_category_id')::uuid from jsonb_array_elements(c.allocations) e
                       order by e->>'expense_category_id' desc limit 1),
       memo = memo || ' (dialog save)'
 where id = (select cr from ids);
select pg_temp.check('a Check Register dialog save with unchanged lines is allowed',
  (select memo like '%(dialog save)' from check_register where id = (select cr from ids)));
select pg_temp.refused('edit payout pay date', format($q$update contractor_payment set pay_date = '2025-12-31' where id = %L$q$, (select cp from ids)), 'can''t be edited');
select pg_temp.refused('edit check date', format($q$update check_register set check_date = '2025-12-31' where id = %L$q$, (select cr from ids)), 'can''t be edited');

-- ── 3. no deletes, live or voided ──
select pg_temp.refused('delete a live payout', format($q$delete from contractor_payment where id = %L$q$, (select cp from ids)), 'Void it instead');
select pg_temp.refused('delete a live payout''s check', format($q$delete from check_register where id = %L$q$, (select cr from ids)), 'Void it instead');

-- ── 4. void the PAYMENT: check goes void too, rides unpaid ──
update contractor_payment set status = 'voided' where id = (select cp from ids);
select pg_temp.check('payment void → check void, rides unpaid',
  (select status = 'void' from check_register where id = (select cr from ids))
  and (select bool_and(payout_status = 'unpaid' and contractor_payment_id is null) from resident_transportation
        where id in ('00000000-0000-0000-0000-00000000f601', '00000000-0000-0000-0000-00000000f602')));

-- ── 5. restore: on the payment while the check is void → refused; on the check → both restored, rides paid ──
select pg_temp.refused('restore the payment while its check is void',
  format($q$update contractor_payment set status = 'recorded' where id = %L$q$, (select cp from ids)), 'Restore this payout''s check');
update check_register set status = 'outstanding' where id = (select cr from ids);
select pg_temp.check('check restored → payment restored, both rides paid by it again',
  (select status = 'recorded' from contractor_payment where id = (select cp from ids))
  and (select bool_and(contractor_payment_id = (select cp from ids) and payout_status = 'paid') from resident_transportation
        where id in ('00000000-0000-0000-0000-00000000f601', '00000000-0000-0000-0000-00000000f602')));

-- ── 6. void on the check; pay F1 again with a new payout; restoring the old one is refused ──
update check_register set status = 'void', voided_reason = 'test' where id = (select cr from ids);
select pg_temp.check('check void → payment void, rides unpaid',
  (select status = 'voided' from contractor_payment where id = (select cp from ids))
  and (select bool_and(contractor_payment_id is null) from resident_transportation
        where id in ('00000000-0000-0000-0000-00000000f601', '00000000-0000-0000-0000-00000000f602')));
create temp table p2 as select pg_temp.pay(array['00000000-0000-0000-0000-00000000f601']::uuid[], 100, 'P6-B') r;
select pg_temp.check('F1 paid by a new payout', (select (r->>'ok')::boolean from p2));
select pg_temp.refused('restore the old check after F1 was paid again',
  format($q$update check_register set status = 'outstanding' where id = %L$q$, (select cr from ids)), 'no longer unpaid|paid again or changed');
select pg_temp.check('refused restore changed nothing: old check void, old payment void, F1 on the new payout, F2 unpaid',
  (select status = 'void' from check_register where id = (select cr from ids))
  and (select status = 'voided' from contractor_payment where id = (select cp from ids))
  and (select contractor_payment_id = (select (r->>'contractor_payment_id')::uuid from p2) from resident_transportation where id = '00000000-0000-0000-0000-00000000f601')
  and (select contractor_payment_id is null from resident_transportation where id = '00000000-0000-0000-0000-00000000f602')
  and (select count(*) = 1 from contractor_payment where status <> 'voided' and '00000000-0000-0000-0000-00000000f601' = any(transport_ride_ids)));

-- ── 7. the reviewer's bypasses on a VOIDED payout and its void check ──
select pg_temp.refused('A6: delete a voided payout (then its check could be restored with nothing behind it)',
  format($q$delete from contractor_payment where id = %L$q$, (select cp from ids)), 'can''t be deleted');
select pg_temp.refused('A5: delete a voided payout''s check (then the payout could be restored with no check)',
  format($q$delete from check_register where id = %L$q$, (select cr from ids)), 'can''t be deleted');
select pg_temp.refused('A2: change a void check''s amount',
  format($q$update check_register set amount = 1, allocations = '[]'::jsonb where id = %L$q$, (select cr from ids)), 'can''t be edited');
select pg_temp.refused('A3: restore + change amount and payee in one statement',
  format($q$update check_register set status = 'outstanding', amount = 5, vendor_id = '00000000-0000-0000-0000-00000000a003' where id = %L$q$, (select cr from ids)), 'can''t be edited');
select pg_temp.refused('A4: change a voided payout''s type / 1099 flag / date',
  format($q$update contractor_payment set taxable_1099 = false, payment_type = 'other', pay_date = '2025-12-31' where id = %L$q$, (select cp from ids)), 'can''t be edited');
select pg_temp.check('after all refusals: old payout voided $200 dated as recorded, old check void $200, both still there',
  (select status = 'voided' and net_amount = 200 and pay_date = '2026-10-26' and payment_type = 'transportation' and taxable_1099
     from contractor_payment where id = (select cp from ids))
  and (select status = 'void' and amount = 200 from check_register where id = (select cr from ids)));

-- ── 7b. driver relinked BEFORE paying: the ride is paid to its stored payee ──
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, who_pays, resident_pay_method)
select '00000000-0000-0000-0000-00000000f604', '00000000-0000-0000-0000-0000000002e1', '2026-10-16', 'medical', id, 'resident_rp', 'backbill'
  from transport_driver where driver_key = 'gina_walker';
update transport_driver set vendor_id = '00000000-0000-0000-0000-00000000a003' where driver_key = 'gina_walker';
create temp table p4 as select pg_temp.pay(array['00000000-0000-0000-0000-00000000f604']::uuid[], 100, 'P6-D') r;
select pg_temp.check('relink then pay: ride, PNI charge, payment and check all name Gina',
  (select (r->>'ok')::boolean and r->>'payee_name' = 'Gina Walker' from p4)
  and (select r.vendor_id = '00000000-0000-0000-0000-00000000a001' and t.description like '% – Gina Walker'
         from resident_transportation r join pni_transaction t on t.id = r.pni_transaction_id
        where r.id = '00000000-0000-0000-0000-00000000f604')
  and (select vendor_id = '00000000-0000-0000-0000-00000000a001' from contractor_payment where id = (select (r->>'contractor_payment_id')::uuid from p4)));
update transport_driver set vendor_id = '00000000-0000-0000-0000-00000000a001' where driver_key = 'gina_walker';

-- ── 8. hand-typed transportation payment (no ride ids): behaves as before ──
insert into check_register (id, check_number, llc_id, vendor_id, amount, check_date, check_type) values
  ('00000000-0000-0000-0000-00000000c6c6', 'WF-HAND', 'LLC-0002', '00000000-0000-0000-0000-00000000a002', 260, '2026-10-16', 'contractor');
insert into contractor_payment (id, vendor_id, llc_id, pay_date, net_amount, payment_type, check_register_id, status, source) values
  ('00000000-0000-0000-0000-00000000c6c7', '00000000-0000-0000-0000-00000000a002', 'LLC-0002', '2026-10-16', 260, 'transportation',
   '00000000-0000-0000-0000-00000000c6c6', 'recorded', 'manual');
update contractor_payment set net_amount = 261 where id = '00000000-0000-0000-0000-00000000c6c7';
update check_register set amount = 261 where id = '00000000-0000-0000-0000-00000000c6c6';
update check_register set status = 'void' where id = '00000000-0000-0000-0000-00000000c6c6';
select pg_temp.check('hand-typed payment: edits allowed, register void leaves it recorded (as before this PR)',
  (select status = 'recorded' and net_amount = 261 from contractor_payment where id = '00000000-0000-0000-0000-00000000c6c7'));
update contractor_payment set status = 'voided' where id = '00000000-0000-0000-0000-00000000c6c7';
delete from contractor_payment where id = '00000000-0000-0000-0000-00000000c6c7';
select pg_temp.check('hand-typed payment: void/delete allowed', not exists (select 1 from contractor_payment where id = '00000000-0000-0000-0000-00000000c6c7'));

-- ── 9. PNI description and payout memo name the same payee ──
select pg_temp.check('Compass ride''s PNI charge names the vendor on file (Goutham Rattu), not the driver label',
  (select p.description = 'Transportation – Medical – Goutham Rattu'
     from resident_transportation r join pni_transaction p on p.id = r.pni_transaction_id
    where r.id = '00000000-0000-0000-0000-00000000f603'));
create temp table p3 as select pg_temp.pay(array['00000000-0000-0000-0000-00000000f603']::uuid[],
  (select ride_total from resident_transportation where id = '00000000-0000-0000-0000-00000000f603'), 'P6-C',
  '00000000-0000-0000-0000-00000000a006') r;
select pg_temp.check('Compass payout: payee, check memo and ledger all name Goutham Rattu',
  (select (r->>'ok')::boolean and r->>'payee_name' = 'Goutham Rattu' from p3)
  and (select memo like 'Transportation - Goutham Rattu - %' and vendor_id = '00000000-0000-0000-0000-00000000a006'
         from check_register where id = (select (r->>'check_register_id')::uuid from p3))
  and (select vendor_id = '00000000-0000-0000-0000-00000000a006' from contractor_payment where id = (select (r->>'contractor_payment_id')::uuid from p3)));
select pg_temp.check('payee names for the payout screen',
  (select payee_name = 'Goutham Rattu' from transport_payee_names(array['00000000-0000-0000-0000-00000000a006']::uuid[])));

select pg_temp.check('clients cannot call the guard functions',
  not has_function_privilege('authenticated', 'public.tg_contractor_payment_transport_guard()', 'execute')
  and not has_function_privilege('authenticated', 'public.tg_check_register_transport_guard()', 'execute')
  and not has_function_privilege('anon', 'public.transport_payee_names(uuid[])', 'execute'));

\echo 'transportation rides payout protections: all checks passed'
