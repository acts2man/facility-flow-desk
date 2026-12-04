-- Part C (after the migration): the same scenarios again, then compare and report.
do $c$
declare w uuid; i_item uuid; t text; out text := ''; n_pass int := 0; n_fail int := 0; b text; a text; ok boolean; added text; removed text;
begin
  select v::uuid into w from ctx where k = 'w'; select v::uuid into i_item from ctx where k = 'item';
  insert into trgs select 'after', t.tgname, md5(pg_get_triggerdef(t.oid)) from pg_trigger t where t.tgrelid = 'public.task'::regclass and not t.tgisinternal;
  foreach t in array array['birthday_report', 'cash_envelope_pickup', 'pcp_chase_home', 'recurring_task'] loop
    insert into sigs values ('after', t, pg_temp.scen(t, w, i_item, '00e331ef-95d2-4d7a-bed9-96900b569ccf'));
  end loop;
  foreach t in array array['birthday_report', 'cash_envelope_pickup', 'pcp_chase_home', 'recurring_task'] loop
    select sig into b from sigs where phase = 'before' and task_type = t;
    select sig into a from sigs where phase = 'after' and task_type = t;
    ok := b = a and b not like 'ERROR%' and b like '%TRAP_alert=OPEN';
    if ok then n_pass := n_pass + 1; else n_fail := n_fail + 1; end if;
    out := out || (case when ok then 'PASS' else 'FAIL' end) || '|' || t || E' behaves identically before and after the migration, and the trap alert stays OPEN\n   BEFORE: ' || b || E'\n   AFTER : ' || a || E'\n';
  end loop;
  select string_agg(tgname, ', ') into added from (select tgname || ' ' || def_md5 tgname from trgs where phase = 'after' except select tgname || ' ' || def_md5 from trgs where phase = 'before') q;
  select string_agg(tgname, ', ') into removed from (select tgname || ' ' || def_md5 tgname from trgs where phase = 'before' except select tgname || ' ' || def_md5 from trgs where phase = 'after') q;
  ok := (select count(*) from trgs where phase = 'after') = (select count(*) from trgs where phase = 'before') + 1
        and split_part(added, ' ', 1) = 'trg_task_walkthrough_item_clear_urgent_alert' and removed is null;
  if ok then n_pass := n_pass + 1; else n_fail := n_fail + 1; end if;
  out := out || (case when ok then 'PASS' else 'FAIL' end) || '|the ONLY change to the triggers on task is one added trigger: ' || coalesce(split_part(added, ' ', 1), 'NONE') || '; changed or removed: ' || coalesce(removed, 'none')
         || ' (before=' || (select count(*) from trgs where phase = 'before') || ', after=' || (select count(*) from trgs where phase = 'after') || E')\n';
  raise exception E'DRY RUN, ROLLED BACK ON PURPOSE\nPASS=% FAIL=%\n%', n_pass, n_fail, out;
end $c$;
