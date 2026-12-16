insert into zz_out select 'AFTER', pg_temp.zz_matrix();
do $t$ begin
  raise exception E'PROBE RESULT (rolled back)\nBEFORE: %\nAFTER:  %\nhelper anon/public execute=% / %, authenticated=%; storage.objects policies=%',
    (select res from zz_out where phase = 'BEFORE'), (select res from zz_out where phase = 'AFTER'),
    has_function_privilege('anon', 'public.care_home_task_photo_can_add(text)', 'execute'),
    has_function_privilege('public', 'public.care_home_task_photo_can_add(text)', 'execute'),
    has_function_privilege('authenticated', 'public.care_home_task_photo_can_add(text)', 'execute'),
    (select count(*) from pg_policies where schemaname = 'storage' and tablename = 'objects');
end $t$;
