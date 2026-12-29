-- Two overseers who join the CRM at the end of January need to sign in now
-- only to send card receipts. Owner decision 2026-12-24: no tasks and no
-- alerts for them until they join.
--
-- exclude_from_task_assignment is the existing switch every overseer task and
-- alert maker already skips (duty engine, birthday heads-up, filter tasks,
-- past-due time reports, appointment tasks, calendar, fire extinguisher,
-- extension approvers). Their logins stay locked here; an administrator turns
-- them on in User Management (which also lifts the sign-in lock).
-- Undo (late January): set the flag back to false for these two ids.
do $$
declare n int;
begin
  update public.user_profile
     set exclude_from_task_assignment = true
   where id in ('f199d425-f599-4d17-94d6-2a50f7bea652',
                '5f504def-f11a-4f98-a749-a0fe587c53a9');
  get diagnostics n = row_count;
  if n <> 2 then
    raise exception 'expected 2 logins, updated %', n;
  end if;
end $$;
