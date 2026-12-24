-- Owner decision 2026-12-24: two more logins switched on before their owners
-- join the CRM (end of January) get no automatic tasks or alerts either.
-- Same switch as 20261226150300 (exclude_from_task_assignment).
-- Undo (late January): set the flag back to false for these two ids.
do $$
declare n int;
begin
  update public.user_profile
     set exclude_from_task_assignment = true
   where id in ('06e47972-6378-461c-8706-4d1204a95267',
                'e194c649-42d6-45d3-919c-b7cb79b21762');
  get diagnostics n = row_count;
  if n <> 2 then
    raise exception 'expected 2 logins, updated %', n;
  end if;
end $$;
