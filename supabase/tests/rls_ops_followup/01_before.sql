-- BEFORE the migration: the fixture reproduces live's starting point, so the AFTER test is a real change and not an empty one.
\set ON_ERROR_STOP 1
create or replace function pg_temp.ck(p_ok boolean, p_label text) returns void language plpgsql as $$
begin if p_ok then raise notice 'PASS %', p_label; else raise exception 'FAIL %', p_label; end if; end $$;
grant execute on function pg_temp.ck(boolean, text) to public;
create or replace function pg_temp.seen(p_key text, p_sql text) returns bigint language plpgsql as $$
declare n bigint; v uuid;
begin select uid into v from zz_persona where key = p_key; perform set_config('test.uid', coalesce(v::text,''), true); execute p_sql into n; return n; end $$;
grant execute on function pg_temp.seen(text, text) to public;
set role authenticated;
do $$
begin
  perform pg_temp.ck(pg_temp.seen('CARE', 'select count(*) from public.billing_contact') = 1, 'BEFORE: a caregiver can read billing_contact (the problem exists in the fixture)');
  perform pg_temp.ck(pg_temp.seen('TEAMLEAD', 'select count(*) from public.billing_contact') = 1, 'BEFORE: a Team Lead can read billing_contact');
  begin
    perform set_config('test.uid', (select uid::text from zz_persona where key='PLACE'), true);
    update public.billing_contact set notes = 'x' where id = '00000000-0000-0000-0000-0000000000aa';
    perform pg_temp.ck(found, 'BEFORE: a placement agent can change a billing contact');
  end;
  perform pg_temp.ck(pg_temp.seen('ACCT', 'select count(*) from public.invoice_sequence') = 1, 'BEFORE: a finance seat can read invoice_sequence');
  perform pg_temp.ck(pg_temp.seen('CARE', 'select count(*) from public.invoice_sequence') = 0, 'BEFORE: a caregiver cannot read invoice_sequence (already finance-only after #1199)');
end $$;
reset role;
