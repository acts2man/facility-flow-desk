-- Before 20261030180617: convert_to_resident() is refused by its own open lead.
\set ON_ERROR_STOP 1
do $$
declare v_hint text;
begin
  begin
    perform public.convert_to_resident('00000000-0000-0000-0000-00000000000b', '00000000-0000-0000-0000-0000000000b2', '2026-10-30', false);
    raise exception 'expected the old convert_to_resident to be refused by its own lead';
  exception when check_violation then
    get stacked diagnostics v_hint = pg_exception_hint;
  end;
  assert v_hint = 'duplicate_person', 'refused by the duplicate guard';
  raise notice 'before fix: convert_to_resident refused by its own open lead — passed';
end $$;
