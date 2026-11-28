-- State S2: the live-faithful fixture + BOTH migrations (#1240 and 20261128214500), in whichever order the caller applied them.
-- Each of the 13 seats attempts a real insert / update / delete on the tables; every write is rolled back.
begin;
set client_min_messages to notice;
set role authenticated;
do $$
declare r record;
begin
  select * into r from pg_temp.matrix(null);
  perform pg_temp.ck(format('full matrix: %s real writes (13 seats x every probe), %s differ from the hand-written expectation %s', r.total, r.bad, r.detail), r.bad = 0);
  select * into r from pg_temp.matrix(array['accounting_payment','invoice_line_item','collection_case','collection_effort','intercompany_transfer']);
  perform pg_temp.ck(format('the five tables the old #1097 migration covered: %s real writes, %s differ %s', r.total, r.bad, r.detail), r.bad = 0);
end $$;
select pg_temp.ck('a bare placement agent made 0 writes on any probed table',
  (select count(*) filter (where pg_temp.attempt('10000000-0000-0000-0000-000000000004', stmt) = 'WROTE') = 0 from pg_temp.probes()));
reset role;
select pg_temp.ck('anon has no privilege on any of the 14 tables',
  (select count(*) = 0 from information_schema.role_table_grants where grantee in ('anon','PUBLIC') and table_schema = 'public'
      and table_name in ('accounting_invoice','billing_profile','payer_alias','intercompany_transfer','accounting_payment','invoice_line_item',
                         'collection_case','collection_effort','collections_worklist_item','accounting_customer','billing_entity','billing_flag',
                         'billing_flag_group','billing_audit_log')));
do $$
declare v_n int := 0; t text;
begin
  set local role service_role;
  foreach t in array array['accounting_payment','invoice_line_item','collection_case','collection_effort','accounting_customer','billing_entity','billing_flag','billing_flag_group','billing_audit_log'] loop
    execute format('delete from public.%I', t);
    v_n := v_n + 1;
  end loop;
  reset role;
  perform pg_temp.ck('service_role still writes all nine #1240 tables (BYPASSRLS intact)', v_n = 9);
end $$;
rollback;
