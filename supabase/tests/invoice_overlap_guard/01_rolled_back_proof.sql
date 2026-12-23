-- Rolled-back proof for 20261215174500_invoice_period_overlap_guard.sql.
--
-- HOW IT RUNS: the migration text goes FIRST in the same call, then this file. The call is one
-- implicit transaction that ends in an unconditional RAISE EXCEPTION, so NOTHING persists (not the
-- migration, not any invoice, alert, sequence number or next_invoice_date). Verify afterwards with
-- the before/after fingerprint in README.md.
--
-- Part 0 (BEFORE the migration): snapshot the live function bodies, so part 1 can print the exact
-- lines the migration changed. Part 1+ (AFTER the migration): the tests.
--
-- Fixed ids (read-only repro found 2026-12-13): billing profile P (MasterCare Long-Term, usage_based,
-- $4,323.50, next_invoice_date 2026-12-31), resident R (active assignment since 2023-06-09 at facility
-- F), vacant destination bed B in another home.

create temp table _old_src on commit drop as
  select p.proname, p.prosrc
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('generate_transfer_final_invoice','generate_invoices_for_profile',
                       'generate_discharge_final_invoice','generate_admission_catchup_for_profile');


-- Part 0b (BEFORE the migration): run the full 12/31 monthly run with the LIVE (old) code, keep its
-- rows, and roll its writes back. Part (iv) later diffs the new code's rows against these.
create temp table _old_rows (number text, profile uuid, ps date, pe date, total numeric, payer uuid, facility uuid, status text, delivery text) on commit drop;
create temp table _old_run (candidates int, created int, skipped int, errors int) on commit drop;
do $a$
declare r jsonb; js jsonb;
begin
  begin
    r := public.run_recurring_billing(date '2026-12-31', 600);
    select jsonb_agg(jsonb_build_object('number', i.number, 'profile', i.billing_profile_id, 'ps', i.period_start, 'pe', i.period_end,
             'total', i.total, 'payer', i.payer_alias_id, 'facility', i.facility_id, 'status', i.status, 'delivery', i.delivery_status))
      into js from accounting_invoice i where i.created_at = now();
    raise exception 'SUB_ROLLBACK';
  exception when others then if sqlerrm <> 'SUB_ROLLBACK' then raise; end if; end;
  insert into _old_rows select x.number, x.profile, x.ps, x.pe, x.total, x.payer, x.facility, x.status, x.delivery
    from jsonb_to_recordset(js) as x(number text, profile uuid, ps date, pe date, total numeric, payer uuid, facility uuid, status text, delivery text);
  insert into _old_run values ((r->>'candidates')::int, (r->>'invoices_created')::int, (r->>'skipped_no_new_invoice')::int, (r->>'errors')::int);
end $a$;

-- ===================== MIGRATION TEXT IS INSERTED HERE BY assemble.sh =====================
-- @@MIGRATION@@
-- ==========================================================================================

create function pg_temp.inv_dump(p_profile uuid) returns text language sql as $$
  select coalesce(string_agg(format('%s | %s..%s | $%s | %s | %s | email=%s | send_at=%s | type=%s',
           i.number, i.period_start, i.period_end, to_char(i.total,'FM999999990.00'), i.status,
           coalesce(i.delivery_status,'-'), case when i.delivery_email is not null then 'yes' else 'no' end,
           case when i.scheduled_send_at is not null then 'set' else 'null' end, i.invoice_type),
         E'\n          ' order by i.period_start, i.number), '(none)')
    from accounting_invoice i where i.billing_profile_id = p_profile and i.created_at = now();
$$;

create function pg_temp.alert_dump() returns text language sql as $$
  select coalesce(string_agg(format('key=%s | domain=%s | sev=%s | notify=%s | promotable=%s%s          title=%s%s          text=%s',
           a.context_key, a.alert_domain, a.severity, a.notify_roles::text, a.promotable, E'\n', a.title, E'\n', a.description),
         E'\n          ' order by a.context_key), '(none)')
    from system_alert a where a.alert_type = 'invoice_period_overlap' and a.created_at = now();
$$;

create function pg_temp.old_state_md5(p_profile uuid) returns text language sql as $$
  select md5(coalesce(string_agg(i.id::text || i.status || coalesce(i.total::text,'') || coalesce(i.delivery_status,''), ',' order by i.id), ''))
    from accounting_invoice i where i.billing_profile_id = p_profile and i.created_at <> now();
$$;

do $proof$
declare
  P uuid := '0010ecb2-0d32-4dc5-a575-e6aeade4e181';
  R uuid := '5ea5422e-7b90-4b86-9019-baaa88c842ea';
  F uuid := 'd7f27084-3d7e-46de-bc6a-2166a1e8c15c';
  B uuid := 'f31ee437-4392-4d6a-b106-8e3a8828e0d7';
  o text := E'\n';
  r1 jsonb; r2 jsonb; r3 jsonb; r4 jsonb;
  n0 int; n1 int; a0 int; a1 int; a_id1 uuid; a_id2 uuid; md0 text; md1 text;
  rec record; ok boolean; v_tot numeric; v_cnt int; v_h text; v_ovl int; v_alerts_new int; v_ovl_blocked int; v_pay text; v_errs text;
  pass int := 0; fail int := 0;
begin
  -- ---------------------------------------------------------------- PART 1: exact lines changed
  o := o || '=== PART 1: lines changed in each existing function (live body vs migration body, CRs removed) ===' || E'\n';
  for rec in select s.proname from _old_src s order by 1 loop
    declare removed text; added text; begin
      select string_agg(l, E'\n          ' order by l) into removed from (
        select regexp_split_to_table(replace((select prosrc from _old_src where proname = rec.proname), E'\r', ''), E'\n') l
        except all
        select regexp_split_to_table(replace((select p.prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=rec.proname), E'\r', ''), E'\n')) x;
      select string_agg(l, E'\n          ' order by l) into added from (
        select regexp_split_to_table(replace((select p.prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=rec.proname), E'\r', ''), E'\n') l
        except all
        select regexp_split_to_table(replace((select prosrc from _old_src where proname = rec.proname), E'\r', ''), E'\n')) y;
      o := o || format('%s%s  REMOVED LINES:%s          %s%s  ADDED LINES (count): %s', E'\n', rec.proname, E'\n', coalesce(removed,'(none)'), E'\n', (select count(*) from regexp_split_to_table(coalesce(added,''), E'\n') where btrim(regexp_split_to_table) <> ''));
    end;
  end loop;

  -- ---------------------------------------------------------------- PART 2: predicate unit cases on P
  o := o || '=== PART 2: invoice_period_overlap unit cases on profile P (existing: 10/1-10/31, 11/1-11/30; none for December) ===' || E'\n';
  for rec in
    select * from (values
      ('10/15-10/20 inside Oct',            date '2026-10-15', date '2026-10-20', true),
      ('10/31-10/31 last day of Oct (edge)', date '2026-10-31', date '2026-10-31', true),
      ('11/30-11/30 last day of Nov (edge)', date '2026-11-30', date '2026-11-30', true),
      ('10/31-11/01 spans the Oct/Nov seam', date '2026-10-31', date '2026-11-01', true),
      ('12/01-12/31 no December invoice',    date '2026-12-01', date '2026-12-31', false),
      ('12/01-12/01 single day, none',       date '2026-12-01', date '2026-12-01', false)) v(label, s, e, expect)
  loop
    ok := public.invoice_period_overlap(P, null, rec.s, rec.e) = rec.expect;
    if ok then pass := pass + 1; else fail := fail + 1; end if;
    o := o || format('  %s  %s  got=%s expected=%s', case when ok then 'PASS' else 'FAIL' end, rec.label, public.invoice_period_overlap(P, null, rec.s, rec.e), rec.expect) || E'\n';
  end loop;
  ok := not public.invoice_period_overlap(P, gen_random_uuid(), date '2026-10-15', date '2026-10-20');
  if ok then pass := pass + 1; else fail := fail + 1; end if;
  o := o || format('  %s  other payer alias id passed -> no overlap', case when ok then 'PASS' else 'FAIL' end) || E'\n';
  -- void / soft-deleted / credit-memo are ignored (rolled-back sub-block)
  begin
    insert into accounting_invoice select (jsonb_populate_record(null::accounting_invoice, to_jsonb(i) ||
      jsonb_build_object('id', gen_random_uuid(), 'number', 'T-VOID', 'period_start','2026-12-01','period_end','2026-12-31','status','void'))).*
      from accounting_invoice i where i.number = 'LLC0001-INV-2026-0243';
    ok := not public.invoice_period_overlap(P, null, date '2026-12-10', date '2026-12-12');
    if ok then pass := pass + 1; else fail := fail + 1; end if; o := o || format('  %s  VOID invoice 12/1-12/31 is ignored', case when ok then 'PASS' else 'FAIL' end) || E'\n';
    insert into accounting_invoice select (jsonb_populate_record(null::accounting_invoice, to_jsonb(i) ||
      jsonb_build_object('id', gen_random_uuid(), 'number', 'T-SOFT', 'period_start','2026-12-01','period_end','2026-12-31','is_soft_deleted', true))).*
      from accounting_invoice i where i.number = 'LLC0001-INV-2026-0243';
    ok := not public.invoice_period_overlap(P, null, date '2026-12-10', date '2026-12-12');
    if ok then pass := pass + 1; else fail := fail + 1; end if; o := o || format('  %s  SOFT-DELETED invoice 12/1-12/31 is ignored', case when ok then 'PASS' else 'FAIL' end) || E'\n';
    insert into accounting_invoice select (jsonb_populate_record(null::accounting_invoice, to_jsonb(i) ||
      jsonb_build_object('id', gen_random_uuid(), 'number', 'T-CM', 'period_start','2026-12-01','period_end','2026-12-31','invoice_type','credit_memo','status','credit_memo'))).*
      from accounting_invoice i where i.number = 'LLC0001-INV-2026-0243';
    ok := not public.invoice_period_overlap(P, null, date '2026-12-10', date '2026-12-12');
    if ok then pass := pass + 1; else fail := fail + 1; end if; o := o || format('  %s  CREDIT-MEMO invoice 12/1-12/31 is ignored', case when ok then 'PASS' else 'FAIL' end) || E'\n';
    insert into accounting_invoice select (jsonb_populate_record(null::accounting_invoice, to_jsonb(i) ||
      jsonb_build_object('id', gen_random_uuid(), 'number', 'T-OPEN', 'period_start','2026-12-01','period_end','2026-12-30','status','open'))).*
      from accounting_invoice i where i.number = 'LLC0001-INV-2026-0243';
    ok := public.invoice_period_overlap(P, null, date '2026-12-10', date '2026-12-12');
    if ok then pass := pass + 1; else fail := fail + 1; end if; o := o || format('  %s  an OPEN invoice 12/1-12/30 IS an overlap (control)', case when ok then 'PASS' else 'FAIL' end) || E'\n';
    raise exception 'SUB_ROLLBACK';
  exception when others then if sqlerrm <> 'SUB_ROLLBACK' then o := o || '  ERROR in part 2 sub-block: ' || sqlerrm || E'\n'; fail := fail + 1; end if; end;

  -- ---------------------------------------------------------------- TEST (i): 12/31 monthly run, then transfer dated 12/31
  o := o || E'\n=== TEST (i): monthly run for 12/31 first, THEN transfer_resident dated 12/31 (resident R to vacant bed B) ===' || E'\n';
  begin
    select count(*) into n0 from accounting_invoice;
    select count(*) into a0 from system_alert where alert_type = 'invoice_period_overlap';
    md0 := pg_temp.old_state_md5(P);
    r1 := public.generate_invoices_for_profile(P, date '2026-12-31');
    r2 := public.transfer_resident(R, B, date '2026-12-31');
    select count(*) into n1 from accounting_invoice;
    select count(*) into a1 from system_alert where alert_type = 'invoice_period_overlap';
    md1 := pg_temp.old_state_md5(P);
    o := o || '  step 1 monthly run result: created=' || (r1->>'created') || ' invoices_created=' || coalesce(r1->>'invoices_created','?') || E'\n';
    o := o || '  step 2 transfer_resident.final_invoice (what the screen receives): generated=' || (r2->'final_invoice'->>'invoices_generated') || ' overlap_skipped=' || (r2->'final_invoice'->>'invoices_overlap_skipped') || E'\n          message: ' || coalesce(r2->'final_invoice'->>'message','(null)') || E'\n';
    o := o || '  invoices created in this test (every row):' || E'\n          ' || pg_temp.inv_dump(P) || E'\n';
    o := o || '  alerts raised (every row):' || E'\n          ' || pg_temp.alert_dump() || E'\n';
    o := o || format('  invoice count delta=%s (expected +1: only the monthly run)  alert delta=%s (expected +1)  existing-invoice state unchanged (no void/credit): %s', n1-n0, a1-a0, md0 = md1) || E'\n';
    ok := (n1-n0 = 1) and (a1-a0 = 1) and md0 = md1 and (r2->'final_invoice'->>'invoices_overlap_skipped')::int = 1 and (r2->'final_invoice'->>'invoices_generated')::int = 0;
    if ok then pass := pass + 1; else fail := fail + 1; end if; o := o || '  ' || case when ok then 'PASS' else 'FAIL' end || ' (i)' || E'\n';
    -- idempotency: calling the transfer generator again must not raise a second alert
    select id into a_id1 from system_alert where alert_type='invoice_period_overlap' and created_at = now() and resolved_at is null limit 1;
    r3 := public.generate_transfer_final_invoice(R, F, date '2026-12-31', date '2026-12-31');
    select count(*) into v_cnt from system_alert where alert_type='invoice_period_overlap' and created_at = now();
    select id into a_id2 from system_alert where alert_type='invoice_period_overlap' and created_at = now() and resolved_at is null limit 1;
    ok := v_cnt = 1 and a_id1 = a_id2 and (r3->>'invoices_overlap_skipped')::int = 1 and exists (select 1 from jsonb_array_elements(r3->'skipped') e where e->>'alert_id' = a_id1::text);
    if ok then pass := pass + 1; else fail := fail + 1; end if; o := o || format('  %s  repeat call: still ONE open alert (count=%s, same id=%s), invoices after repeat=%s', case when ok then 'PASS' else 'FAIL' end, v_cnt, a_id1 = a_id2, (select count(*) from accounting_invoice) - n0) || E'\n';
    raise exception 'SUB_ROLLBACK';
  exception when others then if sqlerrm <> 'SUB_ROLLBACK' then o := o || '  ERROR in test (i): ' || sqlerrm || E'\n'; fail := fail + 1; end if; end;

  -- ---------------------------------------------------------------- TEST (ii): monthly run, then a mid-month move-out entered afterwards
  o := o || E'\n=== TEST (ii): monthly run for 12/31 first, THEN a move-out dated 12/16 entered afterwards (transfer_resident), plus a discharge-style final for 12/1-12/15 ===' || E'\n';
  begin
    select count(*) into n0 from accounting_invoice;
    select count(*) into a0 from system_alert where alert_type = 'invoice_period_overlap';
    md0 := pg_temp.old_state_md5(P);
    r1 := public.generate_invoices_for_profile(P, date '2026-12-31');
    r2 := public.transfer_resident(R, B, date '2026-12-16');
    r4 := public.generate_discharge_final_invoice(P, date '2026-12-01', date '2026-12-15', 'discharged', date '2026-12-31', date '2026-12-15');
    select count(*) into n1 from accounting_invoice;
    select count(*) into a1 from system_alert where alert_type = 'invoice_period_overlap';
    md1 := pg_temp.old_state_md5(P);
    o := o || '  transfer_resident.final_invoice: generated=' || (r2->'final_invoice'->>'invoices_generated') || ' overlap_skipped=' || (r2->'final_invoice'->>'invoices_overlap_skipped') || E'\n          message: ' || coalesce(r2->'final_invoice'->>'message','(null)') || E'\n';
    o := o || '  discharge final for 12/1-12/15 returned: ' || r4::text || E'\n';
    o := o || '  invoices created in this test (every row):' || E'\n          ' || pg_temp.inv_dump(P) || E'\n';
    o := o || '  alerts raised (every row):' || E'\n          ' || pg_temp.alert_dump() || E'\n';
    o := o || format('  invoice count delta=%s (expected +1)  alert delta=%s (expected +1)  existing-invoice state unchanged: %s', n1-n0, a1-a0, md0 = md1) || E'\n';
    ok := (n1-n0 = 1) and (a1-a0 = 1) and md0 = md1 and (r2->'final_invoice'->>'invoices_overlap_skipped')::int = 1 and (r4->>'created')::boolean = false;
    if ok then pass := pass + 1; else fail := fail + 1; end if; o := o || '  ' || case when ok then 'PASS' else 'FAIL' end || ' (ii)' || E'\n';
    raise exception 'SUB_ROLLBACK';
  exception when others then if sqlerrm <> 'SUB_ROLLBACK' then o := o || '  ERROR in test (ii): ' || sqlerrm || E'\n'; fail := fail + 1; end if; end;

  -- ---------------------------------------------------------------- TEST (iii): move-out BEFORE the monthly run
  o := o || E'\n=== TEST (iii): move-out dated 12/16 entered BEFORE the monthly run, THEN the 12/31 monthly run ===' || E'\n';
  begin
    select count(*) into n0 from accounting_invoice;
    select count(*) into a0 from system_alert where alert_type = 'invoice_period_overlap';
    r2 := public.transfer_resident(R, B, date '2026-12-16');
    r1 := public.generate_invoices_for_profile(P, date '2026-12-31');
    select count(*) into n1 from accounting_invoice;
    select count(*) into a1 from system_alert where alert_type = 'invoice_period_overlap';
    o := o || '  step 1 transfer_resident.final_invoice: generated=' || (r2->'final_invoice'->>'invoices_generated') || ' overlap_skipped=' || (r2->'final_invoice'->>'invoices_overlap_skipped') || E'\n';
    o := o || '  step 2 monthly run: created=' || (r1->>'invoices_created') || ' preexisting(covered)=' || (r1->>'invoices_preexisting') || ' overlap_skipped=' || (r1->>'invoices_overlap_skipped') || E'\n';
    o := o || '  invoices created in this test (every row):' || E'\n          ' || pg_temp.inv_dump(P) || E'\n';
    select coalesce(sum(i.total),0), count(*) into v_tot, v_cnt from accounting_invoice i where i.billing_profile_id = P and i.created_at = now();
    select count(*) into v_ovl from accounting_invoice a join accounting_invoice b on b.billing_profile_id = a.billing_profile_id and a.id < b.id
      and coalesce(a.status,'') not in ('void','credit_memo') and coalesce(b.status,'') not in ('void','credit_memo')
      and a.invoice_type <> 'credit_memo' and b.invoice_type <> 'credit_memo' and coalesce(a.is_soft_deleted,false)=false and coalesce(b.is_soft_deleted,false)=false
      and a.period_start <= b.period_end and a.period_end >= b.period_start
    where a.billing_profile_id = P and (a.created_at = now() or b.created_at = now());
    o := o || format('  new invoices=%s total=$%s  overlapping pairs involving a new invoice=%s  alert delta=%s (expected 0)  next_invoice_date now=%s', v_cnt, to_char(v_tot,'FM999999990.00'), v_ovl, a1-a0, (select next_invoice_date from billing_profile where id = P)) || E'\n';
    ok := v_cnt = 2 and v_ovl = 0 and a1-a0 = 0 and (r2->'final_invoice'->>'invoices_generated')::int = 1 and (r1->>'invoices_preexisting')::int = 1 and (r1->>'invoices_created')::int = 1;
    if ok then pass := pass + 1; else fail := fail + 1; end if; o := o || '  ' || case when ok then 'PASS' else 'FAIL' end || ' (iii): final invoice created; monthly run covered the old-home days (preexisting=1) and billed only the new home' || E'\n';
    raise exception 'SUB_ROLLBACK';
  exception when others then if sqlerrm <> 'SUB_ROLLBACK' then o := o || '  ERROR in test (iii): ' || sqlerrm || E'\n'; fail := fail + 1; end if; end;

  -- ---------------------------------------------------------------- TEST (vi): the delivery setting is a one-line change
  o := o || E'\n=== TEST (vi): transfer invoice delivery setting. Same as (iii) step 1, with the setting as shipped, then flipped to hold_for_review ===' || E'\n';
  begin
    r2 := public.transfer_resident(R, B, date '2026-12-16');
    o := o || '  as shipped (auto_send): ' || pg_temp.inv_dump(P) || E'\n';
    ok := (select delivery_status = 'queued' and scheduled_send_at is not null from accounting_invoice where billing_profile_id = P and created_at = now() limit 1);
    if ok then pass := pass + 1; else fail := fail + 1; end if; o := o || '  ' || case when ok then 'PASS' else 'FAIL' end || ' auto_send keeps today''s behaviour (queued + scheduled_send_at set)' || E'\n';
    raise exception 'SUB_ROLLBACK';
  exception when others then if sqlerrm <> 'SUB_ROLLBACK' then o := o || '  ERROR in test (vi-a): ' || sqlerrm || E'\n'; fail := fail + 1; end if; end;
  begin
    execute $f$ create or replace function public.transfer_invoice_delivery_mode() returns text language sql immutable as $b$ select 'hold_for_review'::text; $b$ $f$;
    r2 := public.transfer_resident(R, B, date '2026-12-16');
    o := o || '  after the one-line change (hold_for_review): ' || pg_temp.inv_dump(P) || E'\n';
    ok := (select delivery_status = 'not_sent' and scheduled_send_at is null and delivery_email is not null from accounting_invoice where billing_profile_id = P and created_at = now() limit 1);
    if ok then pass := pass + 1; else fail := fail + 1; end if; o := o || '  ' || case when ok then 'PASS' else 'FAIL' end || ' hold_for_review gives not_sent, no scheduled send, email address kept' || E'\n';
    raise exception 'SUB_ROLLBACK';
  exception when others then if sqlerrm <> 'SUB_ROLLBACK' then o := o || '  ERROR in test (vi-b): ' || sqlerrm || E'\n'; fail := fail + 1; end if; end;
  ok := public.transfer_invoice_delivery_mode() = 'auto_send';
  if ok then pass := pass + 1; else fail := fail + 1; end if; o := o || '  ' || case when ok then 'PASS' else 'FAIL' end || ' setting is back to auto_send after the sub-block rolled back' || E'\n';

  -- ---------------------------------------------------------------- TEST (v): legitimate overlapping pairs
  o := o || E'\n=== TEST (v): legitimate overlapping pairs (rate adjustment, returned-check fee, back billing, back rent) ===' || E'\n';
  for rec in
    select i.number, i.period_start, i.period_end, i.total, i.status, i.created_at::date cdate,
           left(coalesce(i.notes,''), 40) notes,
           (select string_agg(o2.invoice_number || ' ' || o2.period_start || '..' || o2.period_end || ' $' || o2.total, '; ' order by o2.period_start)
              from public.invoice_period_overlaps(i.billing_profile_id, null, i.period_start, i.period_end) o2 where o2.invoice_number <> i.number) overlaps_with
      from accounting_invoice i
     where i.number in ('LLC0001-INV-2026-0218','LLC0010-INV-2026-0128','LLC0003-INV-2026-0060','LLC0008-INV-2026-0012')
     order by i.number
  loop
    o := o || format('  %s | %s..%s | $%s | %s | created %s | notes="%s"%s          overlaps (already on file): %s', rec.number, rec.period_start, rec.period_end, rec.total, rec.status, rec.cdate, rec.notes, E'\n', coalesce(rec.overlaps_with,'(none)')) || E'\n';
  end loop;
  begin
    -- a manual invoice (the screens insert straight into accounting_invoice) that overlaps an existing one is NOT blocked
    insert into accounting_invoice select (jsonb_populate_record(null::accounting_invoice, to_jsonb(i) ||
      jsonb_build_object('id', gen_random_uuid(), 'number', 'T-MANUAL-ADJ', 'period_start','2026-11-10','period_end','2026-11-20','total',100,'subtotal',100,'balance',100))).*
      from accounting_invoice i where i.number = 'LLC0001-INV-2026-0243';
    get diagnostics v_cnt = row_count;
    ok := v_cnt = 1 and public.invoice_period_overlap(P, null, date '2026-11-10', date '2026-11-20');
    if ok then pass := pass + 1; else fail := fail + 1; end if;
    o := o || format('  %s  manual overlapping invoice inserted directly (rows=%s) - the guard lives in the generators only, so manual entry is not blocked', case when ok then 'PASS' else 'FAIL' end, v_cnt) || E'\n';
    raise exception 'SUB_ROLLBACK';
  exception when others then if sqlerrm <> 'SUB_ROLLBACK' then o := o || '  ERROR in test (v): ' || sqlerrm || E'\n'; fail := fail + 1; end if; end;

  -- ---------------------------------------------------------------- TEST (iv): the full 12/31 run
  o := o || E'\n=== TEST (vii): a manual invoice 12/10-12/20 already exists, then the 12/31 monthly run for the same profile (partial overlap, not an exact match) ===' || E'\n';
  begin
    insert into accounting_invoice select (jsonb_populate_record(null::accounting_invoice, to_jsonb(i) ||
      jsonb_build_object('id', gen_random_uuid(), 'number', 'T-PARTIAL', 'period_start','2026-12-10','period_end','2026-12-20','total',100,'subtotal',100,'balance',100,'created_at', now()))).*
      from accounting_invoice i where i.number = 'LLC0001-INV-2026-0243';
    select count(*) into n0 from accounting_invoice;
    r1 := public.generate_invoices_for_profile(P, date '2026-12-31');
    r2 := public.generate_invoices_for_profile(P, date '2026-12-31');
    select count(*) into n1 from accounting_invoice;
    select count(*) into a1 from system_alert where alert_type = 'invoice_period_overlap' and created_at = now();
    o := o || '  run 1: created=' || (r1->>'created') || ' overlap_skipped=' || (r1->>'invoices_overlap_skipped') || ' next_invoice_date=' || (r1->>'next_invoice_date') || E'\n';
    o := o || '  run 2 (repeat): created=' || (r2->>'created') || ' overlap_skipped=' || (r2->>'invoices_overlap_skipped') || ' next_invoice_date=' || (r2->>'next_invoice_date') || E'\n';
    o := o || '  alerts raised (every row):' || E'\n          ' || pg_temp.alert_dump() || E'\n';
    o := o || format('  new invoices from the two runs=%s (expected 0); open overlap alerts=%s (expected 1); profile next_invoice_date still %s (expected 2026-12-31)', n1-n0, a1, (select next_invoice_date from billing_profile where id = P)) || E'\n';
    ok := n1-n0 = 0 and a1 = 1 and (select next_invoice_date from billing_profile where id = P) = date '2026-12-31' and (r1->>'created')::boolean = false and (r1->>'invoices_overlap_skipped')::int = 1;
    if ok then pass := pass + 1; else fail := fail + 1; end if; o := o || '  ' || case when ok then 'PASS' else 'FAIL' end || ' (vii): nothing created, one alert, date not advanced (nothing silently dropped)' || E'\n';
    raise exception 'SUB_ROLLBACK';
  exception when others then if sqlerrm <> 'SUB_ROLLBACK' then o := o || '  ERROR in test (vii): ' || sqlerrm || E'\n'; fail := fail + 1; end if; end;

  o := o || E'\n=== TEST (iv): full run_recurring_billing for 12/31 with the new code, diffed row by row against the OLD code run in the same transaction ===' || E'\n';
  begin
    r1 := public.run_recurring_billing(date '2026-12-31', 600);
    create temp table _n on commit drop as
      select i.id, i.number, i.billing_profile_id, i.payer_alias_id, i.facility_id, i.period_start, i.period_end, i.total, i.invoice_type, i.delivery_status
        from accounting_invoice i where i.created_at = now();
    select count(*), coalesce(sum(total),0) into v_cnt, v_tot from _n;
    select count(*) into v_ovl from _n a join accounting_invoice x on x.billing_profile_id = a.billing_profile_id and x.id <> a.id
       and coalesce(x.status,'') not in ('void','credit_memo') and x.invoice_type <> 'credit_memo' and coalesce(x.is_soft_deleted,false) = false
       and x.period_start is not null and x.period_end is not null and a.period_start <= x.period_end and a.period_end >= x.period_start
       and (x.created_at <> now() or x.id > a.id);
    select coalesce(sum((e->'result'->>'invoices_overlap_skipped')::int),0) into v_ovl_blocked from jsonb_array_elements(r1->'results') e;
    select count(*) into v_alerts_new from system_alert where alert_type = 'invoice_period_overlap' and created_at = now();
    o := o || format('  NEW code: candidates=%s processed=%s created=%s skipped=%s errors=%s partial=%s | rows=%s total=$%s | overlaps (new vs all)=%s | overlap-skipped segments=%s | overlap alerts raised=%s',
          r1->>'candidates', r1->>'processed', r1->>'invoices_created', r1->>'skipped_no_new_invoice', r1->>'errors', r1->>'partial_completion', v_cnt, v_tot, v_ovl, v_ovl_blocked, v_alerts_new) || E'\n';
    select format('OLD code (same transaction, run just before): candidates=%s created=%s skipped=%s errors=%s | rows=%s total=$%s', candidates, created, skipped, errors, (select count(*) from _old_rows), (select coalesce(sum(total),0) from _old_rows)) into v_pay from _old_run;
    o := o || '  ' || v_pay || E'\n';
    o := o || '  by payer NEW: ' || (select string_agg(coalesce(pa.alias,'?')||'='||c||'/'||s, '; ' order by pa.alias) from (select payer_alias_id, count(*) c, sum(total) s from _n group by 1) g left join payer_alias pa on pa.id = g.payer_alias_id) || E'\n';
    o := o || '  by payer OLD: ' || (select string_agg(coalesce(pa.alias,'?')||'='||c||'/'||s, '; ' order by pa.alias) from (select payer, count(*) c, sum(total) s from _old_rows group by 1) g left join payer_alias pa on pa.id = g.payer) || E'\n';
    select count(*) into v_ovl_blocked from (select number, profile, ps, pe, total from _old_rows except select number, billing_profile_id, period_start, period_end, total from _n) d;
    select count(*) into v_alerts_new from (select number, billing_profile_id, period_start, period_end, total from _n except select number, profile, ps, pe, total from _old_rows) d;
    o := o || format('  rows only in OLD=%s, rows only in NEW=%s (same invoice number, profile, period AND total on both sides = 0 and 0)', v_ovl_blocked, v_alerts_new) || E'\n';
    for rec in select coalesce(a.number, b.number) number, a.profile, a.ps, a.pe, a.total old_total, b.billing_profile_id, b.period_start, b.period_end, b.total new_total
                 from _old_rows a full join _n b on a.number = b.number
                where (a.number is null or b.number is null or a.total is distinct from b.total or a.ps is distinct from b.period_start or a.pe is distinct from b.period_end or a.profile is distinct from b.billing_profile_id)
                order by 1 loop
      o := o || format('    DIFF %s | old %s..%s $%s | new %s..%s $%s | profile %s', rec.number, rec.ps, rec.pe, rec.old_total, rec.period_start, rec.period_end, rec.new_total, coalesce(rec.profile, rec.billing_profile_id)) || E'\n';
    end loop;
    ok := (r1->>'invoices_created')::int = 264 and (r1->>'errors')::int = 0 and v_ovl = 0 and v_alerts_new = 0 and v_ovl_blocked = 0 and v_cnt = 264;
    if ok then pass := pass + 1; else fail := fail + 1; end if; o := o || '  ' || case when ok then 'PASS' else 'FAIL' end || ' (iv)' || E'\n';
    raise exception 'SUB_ROLLBACK';
  exception when others then if sqlerrm <> 'SUB_ROLLBACK' then o := o || '  ERROR in test (iv): ' || sqlerrm || E'\n'; fail := fail + 1; end if; end;

  o := o || format(E'\nSUMMARY: %s PASS, %s FAIL', pass, fail);
  raise exception 'PROOF-ROLLBACK %', o;
end
$proof$;
