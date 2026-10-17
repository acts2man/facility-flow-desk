-- Third independent review (2026-10-17), owner decisions:
--   A. pni_transaction_id is set/cleared only by the PNI sync trigger, and
--      never on a paid ride.
--   B. Restoring a voided ride payout re-checks every ride against what was
--      paid (resident, payer, pay method, LLC, date, amount, payee) and the
--      check's coding against coding rebuilt from the rides now.
--   C. A ride dated after today (Pacific) can't be paid; the payout's period
--      comes from the rides, never from the caller.
-- Every check is recorded and the full list is printed, so a run before the
-- fixes shows each one failing. Ride dates are relative to today where it
-- matters, so this file doesn't go stale. Runs after 06.
\set ON_ERROR_STOP on

create temp table proof_result (n serial, ok boolean, name text, detail text);
create or replace function pg_temp.proof(label text, ok boolean, detail text default null) returns void language sql as $$
  insert into proof_result (ok, name, detail) values (coalesce(ok, false), label, detail) $$;
-- true when the statement is refused (any error), false when it goes through.
create or replace function pg_temp.refused(stmt text) returns boolean language plpgsql as $$
begin
  begin execute stmt; exception when others then return true; end;
  return false;
end $$;
-- Setup step that must not stop the file (before the fixes some of them hit
-- other guards because an earlier check let something through).
create or replace function pg_temp.try(stmt text) returns void language plpgsql as $$
begin
  begin execute stmt; exception when others then raise notice 'setup step refused: %', sqlerrm; end;
end $$;
create or replace function pg_temp.pay(ids uuid[], amt numeric, ref text, p_start date default null, p_end date default null)
returns jsonb language sql as $$
  select record_transport_payout('LLC-0002', '00000000-0000-0000-0000-00000000a001', ids,
           (now() at time zone 'America/Los_Angeles')::date, amt, 'ach', ref, null, p_start, p_end, null, false)
$$;
create or replace function pg_temp.live_charges(res uuid) returns bigint language sql as $$
  select count(*) from pni_transaction where resident_id = res and voided_at is null and deleted_at is null $$;

select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-0000000004a1', false);
select set_config('test.can_run_payout', 'on', false);
update transport_driver set base_rate = 100, vendor_id = '00000000-0000-0000-0000-00000000a001' where driver_key = 'gina_walker';

-- Ann (Elm, LLC-0002 from Oct 11): G1 backbilled, G2 LLC-paid. A second
-- resident, Bea, also at Elm, with her own manual PNI charge.
insert into resident (id, first_name, last_name, llc_id) values ('00000000-0000-0000-0000-0000000007b1', 'Bea', 'Other', 'LLC-0002');
insert into assignment (id, resident_id, bed_id, start_date, end_date, status) values
  ('00000000-0000-0000-0000-0000000007b2', '00000000-0000-0000-0000-0000000007b1', '00000000-0000-0000-0000-0000000001b1', '2026-10-01', null, 'active');
insert into pni_transaction (id, resident_id, llc_id, txn_type, amount, transaction_date, description) values
  ('00000000-0000-0000-0000-0000000007b3', '00000000-0000-0000-0000-0000000007b1', 'LLC-0002', 'purchase', 5, '2026-10-12', 'Haircut');
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, who_pays, resident_pay_method)
select v.id::uuid, '00000000-0000-0000-0000-0000000002e1', v.d::date, 'medical', d.id, v.who, v.how
  from (values ('00000000-0000-0000-0000-0000000007a1', '2026-10-12', 'resident_rp', 'backbill'),
               ('00000000-0000-0000-0000-0000000007a2', '2026-10-13', 'llc', null)) v(id, d, who, how)
  join transport_driver d on d.driver_key = 'gina_walker';
create temp table g1_before as
  select pni_transaction_id charge from resident_transportation where id = '00000000-0000-0000-0000-0000000007a1';

-- ── A. charge link ──
-- A1 unpaid ride: a client may not set or clear the link (only the sync does).
select pg_temp.proof('A1 unpaid ride: clearing pni_transaction_id directly is refused',
  pg_temp.refused($q$update resident_transportation set pni_transaction_id = null where id = '00000000-0000-0000-0000-0000000007a1'$q$));
select pg_temp.proof('A2 unpaid ride: pointing pni_transaction_id at another resident''s charge is refused',
  pg_temp.refused($q$update resident_transportation set pni_transaction_id = '00000000-0000-0000-0000-0000000007b3' where id = '00000000-0000-0000-0000-0000000007a1'$q$));
select pg_temp.proof('A3 a new ride can''t be inserted already linked to a charge',
  pg_temp.refused($q$insert into resident_transportation (resident_id, appointment_date, appointment_category, pni_transaction_id) values ('00000000-0000-0000-0000-0000000002e1', '2026-10-12', 'medical', '00000000-0000-0000-0000-0000000007b3')$q$));
-- A4: one statement per step (a single SELECT would read one snapshot).
create temp table a4 (step text, ok boolean);
insert into a4 select 'to llc accepted', not pg_temp.refused($q$update resident_transportation set who_pays = 'llc', resident_pay_method = null where id = '00000000-0000-0000-0000-0000000007a1'$q$);
insert into a4 select 'link cleared by sync', pni_transaction_id is null from resident_transportation where id = '00000000-0000-0000-0000-0000000007a1';
insert into a4 select 'back to backbill accepted', not pg_temp.refused($q$update resident_transportation set who_pays = 'resident_rp', resident_pay_method = 'backbill' where id = '00000000-0000-0000-0000-0000000007a1'$q$);
insert into a4 select 'link re-created by sync', pni_transaction_id is not null from resident_transportation where id = '00000000-0000-0000-0000-0000000007a1';
select pg_temp.proof('A4 the sync still manages the link: switching the payer away clears it, back re-creates it',
  (select bool_and(ok) and count(*) = 4 from a4), (select string_agg(step || '=' || ok, '; ') from a4));

create temp table pay1 as select pg_temp.pay(array['00000000-0000-0000-0000-0000000007a1', '00000000-0000-0000-0000-0000000007a2']::uuid[], 200, 'R3-A') r;
create temp table ids as select (r->>'contractor_payment_id')::uuid cp, (r->>'check_register_id')::uuid cr, r from pay1;
create temp table paid_charge as
  select pni_transaction_id charge from resident_transportation where id = '00000000-0000-0000-0000-0000000007a1';
select pg_temp.proof('setup: both rides paid by one payout', (select (r->>'ok')::boolean from ids)
  and (select count(*) = 2 from resident_transportation where contractor_payment_id = (select cp from ids)), (select r::text from ids));

select pg_temp.proof('A5 paid ride: clearing pni_transaction_id is refused (would double-charge the resident)',
  pg_temp.refused($q$update resident_transportation set pni_transaction_id = null where id = '00000000-0000-0000-0000-0000000007a1'$q$));
select pg_temp.proof('A6 paid ride: pointing it at another resident''s charge is refused',
  pg_temp.refused($q$update resident_transportation set pni_transaction_id = '00000000-0000-0000-0000-0000000007b3' where id = '00000000-0000-0000-0000-0000000007a1'$q$));
select pg_temp.proof('A7 after the attempts: Ann still has exactly one live charge for G1, Bea''s $5 haircut untouched',
  (select pni_transaction_id = (select charge from paid_charge) from resident_transportation where id = '00000000-0000-0000-0000-0000000007a1')
  and (select amount = 5 and description = 'Haircut' and resident_id = '00000000-0000-0000-0000-0000000007b1'
         from pni_transaction where id = '00000000-0000-0000-0000-0000000007b3')
  and (select count(*) = 1 from pni_transaction t where t.voided_at is null and t.deleted_at is null
         and t.resident_id = '00000000-0000-0000-0000-0000000002e1' and t.transaction_date = '2026-10-12'
         and t.description like 'Transportation – %'),
  (select string_agg(amount::text || '@' || transaction_date::text, ',') from pni_transaction
    where resident_id = '00000000-0000-0000-0000-0000000002e1' and voided_at is null and deleted_at is null));
select pg_temp.proof('A8 paid ride: notes still editable',
  not pg_temp.refused($q$update resident_transportation set notes = 'r3 note' where id = '00000000-0000-0000-0000-0000000007a1'$q$));

-- ── B. restore re-checks every ride ──
-- Each scenario starts from: payout voided (so its check is void), rides unpaid.
create or replace function pg_temp.revoid() returns void language plpgsql as $$
begin
  perform pg_temp.try(format($q$update check_register set status = 'void', voided_reason = 'r3' where id = %L and status <> 'void'$q$, (select cr from ids)));
  perform pg_temp.try(format($q$update contractor_payment set status = 'voided' where id = %L and status <> 'voided'$q$, (select cp from ids)));
end $$;
create or replace function pg_temp.restore_refused() returns boolean language sql as $$
  select pg_temp.refused(format($q$update check_register set status = 'outstanding' where id = %L$q$, (select cr from ids)))
$$;

-- B1 resident moved while voided.
select pg_temp.revoid();
select pg_temp.try($q$update resident_transportation set resident_id = '00000000-0000-0000-0000-0000000007b1' where id = '00000000-0000-0000-0000-0000000007a1'$q$);
select pg_temp.proof('B1 restore refused after a ride moved to another resident', pg_temp.restore_refused());
select pg_temp.proof('B1b nothing restored: payout voided, check void, rides unpaid',
  (select status = 'voided' from contractor_payment where id = (select cp from ids))
  and (select status = 'void' from check_register where id = (select cr from ids))
  and (select bool_and(contractor_payment_id is null) from resident_transportation
        where id in ('00000000-0000-0000-0000-0000000007a1', '00000000-0000-0000-0000-0000000007a2')));
select pg_temp.revoid();
select pg_temp.try($q$update resident_transportation set resident_id = '00000000-0000-0000-0000-0000000002e1' where id = '00000000-0000-0000-0000-0000000007a1'$q$);

-- B2 payer switched (LLC-paid → backbilled) while voided.
select pg_temp.revoid();
select pg_temp.try($q$update resident_transportation set who_pays = 'resident_rp', resident_pay_method = 'backbill' where id = '00000000-0000-0000-0000-0000000007a2'$q$);
select pg_temp.proof('B2 restore refused after an LLC-paid ride was switched to backbilled', pg_temp.restore_refused());
select pg_temp.revoid();
select pg_temp.try($q$update resident_transportation set who_pays = 'llc', resident_pay_method = null where id = '00000000-0000-0000-0000-0000000007a2'$q$);

-- B3 date moved while voided (same total, same home).
select pg_temp.revoid();
select pg_temp.try($q$update resident_transportation set appointment_date = '2026-10-14' where id = '00000000-0000-0000-0000-0000000007a2'$q$);
select pg_temp.proof('B3 restore refused after a ride''s date moved', pg_temp.restore_refused());
select pg_temp.revoid();
select pg_temp.try($q$update resident_transportation set appointment_date = '2026-10-13' where id = '00000000-0000-0000-0000-0000000007a2'$q$);

-- B4 rides unchanged, but the resident's home for that date changed (coding no longer matches the check).
select pg_temp.revoid();
insert into facility values ('00000000-0000-0000-0000-0000000007f3', 'Elm II', 'LLC-0002');
insert into room values ('00000000-0000-0000-0000-0000000007f4', '00000000-0000-0000-0000-0000000007f3');
insert into bed values ('00000000-0000-0000-0000-0000000007f5', '00000000-0000-0000-0000-0000000007f4');
create temp table ann_bed as select id, bed_id from assignment where id = '00000000-0000-0000-0000-0000000003a2';
update assignment set bed_id = '00000000-0000-0000-0000-0000000007f5' where id = '00000000-0000-0000-0000-0000000003a2';
select pg_temp.proof('B4 restore refused when the coding rebuilt from the rides no longer matches the check (home changed)', pg_temp.restore_refused());
select pg_temp.revoid();
update assignment set bed_id = (select bed_id from ann_bed) where id = '00000000-0000-0000-0000-0000000003a2';

-- B5 nothing changed → restore goes through and both rides are paid again.
select pg_temp.revoid();
create temp table b5 (step text, ok boolean);
insert into b5 select 'restore accepted', not pg_temp.restore_refused();
insert into b5 select 'payout recorded', status = 'recorded' from contractor_payment where id = (select cp from ids);
insert into b5 select 'both rides paid by it', count(*) = 2 from resident_transportation where contractor_payment_id = (select cp from ids);
select pg_temp.proof('B5 restore with nothing changed still goes through',
  (select bool_and(ok) and count(*) = 3 from b5), (select string_agg(step || '=' || ok, '; ') from b5));

-- ── C. future rides and the period ──
insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, who_pays)
select '00000000-0000-0000-0000-0000000007c1', '00000000-0000-0000-0000-0000000002e1',
       (now() at time zone 'America/Los_Angeles')::date + 30, 'medical', id, 'llc'
  from transport_driver where driver_key = 'gina_walker';
create temp table counts_before as select (select count(*) from check_register) cr, (select count(*) from contractor_payment) cp;
create temp table fut as select pg_temp.pay(array['00000000-0000-0000-0000-0000000007c1']::uuid[], 100, 'R3-FUT') r;
select pg_temp.proof('C1 a ride dated 30 days ahead (Pacific) can''t be paid',
  (select not coalesce((r->>'ok')::boolean, false) from fut), (select r::text from fut));
select pg_temp.proof('C1b and nothing was written (no check, no payment, ride unpaid)',
  (select cr = (select count(*) from check_register) and cp = (select count(*) from contractor_payment) from counts_before)
  and (select contractor_payment_id is null from resident_transportation where id = '00000000-0000-0000-0000-0000000007c1'));

insert into resident_transportation (id, resident_id, appointment_date, appointment_category, driver_id, who_pays)
select '00000000-0000-0000-0000-0000000007c2', '00000000-0000-0000-0000-0000000002e1', '2026-10-15', 'medical', id, 'llc'
  from transport_driver where driver_key = 'gina_walker';
create temp table per as select pg_temp.pay(array['00000000-0000-0000-0000-0000000007c2']::uuid[], 100, 'R3-PER', '2020-01-01', '2020-01-02') r;
select pg_temp.proof('C2 a bogus period from the caller is ignored: the payout''s period is the rides'' dates',
  (select (r->>'ok')::boolean from per)
  and (select period_start = '2026-10-15' and period_end = '2026-10-15'
         from contractor_payment where id = (select (r->>'contractor_payment_id')::uuid from per))
  and (select memo like '%10/15/2026 to 10/15/2026%' from check_register where id = (select (r->>'check_register_id')::uuid from per)),
  (select r::text from per));

-- ── report ──
\o
select n, case when ok then 'PASS' else 'FAIL' end as result, name, left(coalesce(detail, ''), 160) as detail from proof_result order by n;
do $$
declare v_total int; v_ok int;
begin
  select count(*), count(*) filter (where ok) into v_total, v_ok from proof_result;
  if v_ok <> v_total then
    raise exception 'review-3 proofs: % of % FAILED', v_total - v_ok, v_total;
  end if;
  raise notice 'review-3 proofs: %/% passed', v_ok, v_total;
end $$;
\echo 'transportation rides review-3 (charge link, restore re-check, future rides): all checks passed'
