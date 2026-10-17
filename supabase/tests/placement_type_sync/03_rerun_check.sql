-- The migration was applied a second time before this file runs: the Robert
-- correction is guarded on the current value, so it changed nothing more.
\set ON_ERROR_STOP on
do $$
declare v text;
begin
  select placement_type into v from public.resident where id = '0443cb07-fb93-46d9-af28-71d83ab9f9d0';
  if v <> 'in_house' then raise exception 'FAIL: re-run changed Robert to %', v; end if;
  raise notice 'ok: re-running the migration leaves Robert at in_house';
end $$;
