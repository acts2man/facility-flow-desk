-- State S1: the live-faithful fixture + ONLY 20261128214500_placement_agent_no_financial_writes.sql.
-- Every write below really runs and is rolled back.
begin;
set client_min_messages to notice;

select pg_temp.ck('fixture can_write_billing_data() is the live body (md5 be34a52f9d215d235f039962d7ce031f, read from live 2026-11-28)',
  (select md5(prosrc) = 'be34a52f9d215d235f039962d7ce031f' from public.zz_pre_src where proname = 'can_write_billing_data'));

select pg_temp.ck('can_write_billing_data() = live body minus the placement_agent entry, nothing else changed',
  (select md5(p.prosrc) = md5(replace(s.prosrc, ', ''placement_agent''', ''))
     from pg_proc p join pg_namespace n on n.oid = p.pronamespace, public.zz_pre_src s
    where n.nspname = 'public' and p.proname = 'can_write_billing_data' and s.proname = 'can_write_billing_data'));
select pg_temp.ck('placement_agent is NOT in the write predicate',
  (select p.prosrc not like '%placement_agent%' from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'can_write_billing_data'));
select pg_temp.ck('placement_agent IS in the read predicate (pipeline board keeps billing status)',
  (select p.prosrc like '%placement_agent%' from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'can_read_billing_data'));
select pg_temp.ck('the read predicate no longer delegates to the write predicate',
  (select p.prosrc not like '%can_write_billing_data%' from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname = 'can_read_billing_data'));
select pg_temp.ck('both gates are SECURITY DEFINER and not executable by anon or PUBLIC',
  (select count(*) = 2 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('can_read_billing_data','can_write_billing_data')
      and not has_function_privilege('anon', p.oid, 'execute') and p.prosecdef));

do $$
declare s record; v_w boolean; v_r boolean; v_read text := ''; v_exp text := ''; v_changed text := '';
begin
  for s in select z.uid, z.label, z.exp_a, g.w as w0, g.r as r0 from public.zz_seat z join public.zz_pre_gate g using (uid) order by z.label loop
    perform set_config('test.uid', s.uid::text, true);
    select public.can_write_billing_data(), public.can_read_billing_data() into v_w, v_r;
    if v_r is distinct from s.r0 then v_read := v_read || s.label || '; '; end if;
    if v_w is distinct from s.exp_a then v_exp := v_exp || s.label || '; '; end if;
    if v_w is distinct from s.w0 then v_changed := v_changed || s.label || '; '; end if;
  end loop;
  perform pg_temp.ck('no seat''s READ answer changed (13 seats, each equals its pre-migration answer) ' || v_read, v_read = '');
  perform pg_temp.ck('every seat''s write answer equals the hand-written expectation ' || v_exp, v_exp = '');
  perform pg_temp.ck('the ONLY write answers that changed: ' || v_changed,
    v_changed = 'placement_agent; placement_agent WITH Finance tab grant; ');
end $$;

set role authenticated;
do $$
declare r record;
begin
  select * into r from pg_temp.matrix(array['accounting_invoice','billing_profile','payer_alias']);
  perform pg_temp.ck(format('invoice header / billing profile / payer alias: %s real writes over 13 seats, %s differ from the expectation %s', r.total, r.bad, r.detail), r.bad = 0);
  select * into r from pg_temp.matrix(array['intercompany_transfer']);
  perform pg_temp.ck(format('intercompany_transfer is unchanged (already finance-seat on live): %s real writes, %s differ %s', r.total, r.bad, r.detail), r.bad = 0);
end $$;
reset role;

set role authenticated;
select pg_temp.ck('a bare placement agent was blocked from all 9 writes on the three gated tables; an executive made all 9',
  (select count(*) filter (where pg_temp.attempt('10000000-0000-0000-0000-000000000004', stmt) = 'WROTE') = 0
      and count(*) filter (where pg_temp.attempt('10000000-0000-0000-0000-000000000001', stmt) = 'WROTE') = 9
    from pg_temp.probes() where tbl in ('accounting_invoice','billing_profile','payer_alias')));
reset role;

do $$
declare v_n int;
begin
  set local role service_role;
  insert into public.accounting_invoice (total, balance) values (12345, 1);
  get diagnostics v_n = row_count;
  delete from public.accounting_invoice where total = 12345;
  reset role;
  perform pg_temp.ck('service_role still writes the invoice header freely (billing engine unaffected)', v_n = 1);
end $$;

rollback;
