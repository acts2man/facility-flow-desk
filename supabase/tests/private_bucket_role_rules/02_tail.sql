insert into zz_out select 'AFTER', pg_temp.zz_matrix();
do $t$ begin
  raise exception E'PROBE RESULT (rolled back)\nBEFORE:%\nAFTER:%\nchanged or new policies (every other policy, incl. both delete policies, is byte-identical): %\ngates anon/public execute: %/%; policy count %',
    (select res from zz_out where phase = 'BEFORE'), (select res from zz_out where phase = 'AFTER'),
    (select string_agg(p.polname, ', ' order by p.polname) from pg_policy p left join zz_pol z using (polname)
      where p.polrelid = 'storage.objects'::regclass and z.h is distinct from md5(coalesce(pg_get_expr(p.polqual, p.polrelid), '') || '|' || coalesce(pg_get_expr(p.polwithcheck, p.polrelid), ''))),
    has_function_privilege('anon', 'public.storage_can_read_communications()', 'execute') or has_function_privilege('anon', 'public.storage_can_write_communications()', 'execute') or has_function_privilege('anon', 'public.storage_can_use_discharge_paperwork()', 'execute'),
    has_function_privilege('public', 'public.storage_can_read_communications()', 'execute'),
    (select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects');
end $t$;
