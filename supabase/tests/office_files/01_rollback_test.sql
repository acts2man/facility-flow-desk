-- Run the migration text first in the same call, then this block. Always ends in RAISE EXCEPTION (rolls back).
do $t$
declare n int; ok boolean;
begin
  set local role anon;
  begin perform 1 from public.office_file; raise exception 'anon read allowed'; exception when insufficient_privilege then null; end;
  reset role;
  set local role authenticated;
  select count(*) into n from public.office_file; -- no auth.uid(): gate false -> 0 rows
  if n <> 0 then raise exception 'no-login read returned rows'; end if;
  begin
    insert into public.office_file(title,file_name,storage_path) values ('x','x','office-files/x');
    raise exception 'unauthorised insert allowed';
  exception when insufficient_privilege or others then
    if sqlerrm like 'unauthorised%' then raise; end if;
  end;
  reset role;
  raise exception 'PASS: office_file gate checks ok (rolled back)';
end $t$;
