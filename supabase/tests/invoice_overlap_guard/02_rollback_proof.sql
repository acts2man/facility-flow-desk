-- Rolled-back proof that the rollback file restores the four generator bodies exactly.
-- Order inside the one call: snapshot live bodies -> rollback text -> compare -> RAISE (nothing persists).
-- Run against live BEFORE the migration is merged, the rollback's function bodies must equal the live bodies

create temp table _old_src on commit drop as
  select p.proname, p.prosrc
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
   where n.nspname = 'public'
     and p.proname in ('generate_transfer_final_invoice','generate_invoices_for_profile',
                       'generate_discharge_final_invoice','generate_admission_catchup_for_profile');

-- @@ROLLBACK@@

do $rb$
declare o text := E'\n=== ROLLBACK PROOF ===\n'; rec record; pass int := 0; fail int := 0; ok boolean; v_cnt int; v_rest text;
begin
  for rec in select s.proname, s.prosrc old_src,
                    (select p.prosrc from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=s.proname) new_src
               from _old_src s order by 1 loop
    ok := md5(replace(rec.old_src, E'\r', '')) = md5(replace(rec.new_src, E'\r', ''));
    if ok then pass := pass + 1; else fail := fail + 1; end if;
    o := o || format('  %s  %s restored: md5 live-before=%s after-rollback=%s', case when ok then 'PASS' else 'FAIL' end, rec.proname,
                     md5(replace(rec.old_src, E'\r', '')), md5(replace(rec.new_src, E'\r', ''))) || E'\n';
  end loop;
  select count(*) into v_cnt from pg_proc p join pg_namespace n on n.oid=p.pronamespace
   where n.nspname='public' and p.proname in ('invoice_period_overlaps','invoice_period_overlap','transfer_invoice_delivery_mode','invoice_overlap_alert_raise');
  ok := v_cnt = 0;
  if ok then pass := pass + 1; else fail := fail + 1; end if;
  o := o || format('  %s  the four new functions are gone (remaining=%s)', case when ok then 'PASS' else 'FAIL' end, v_cnt) || E'\n';
  o := o || format('SUMMARY: %s PASS, %s FAIL', pass, fail);
  raise exception 'PROOF-ROLLBACK %', o;
end $rb$;
