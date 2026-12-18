-- An overseer records a hold for resident 1 through the API role.
set role authenticated; select set_config('test.uid','00000000-0000-0000-0000-0000000000b2', false);
insert into public.resident_hold_event (resident_id, status) values ('00000000-0000-0000-0000-000000000001', 'active');
reset role; select set_config('test.uid','', false);
-- A manager records a hold for resident 2.
set role authenticated; select set_config('test.uid','00000000-0000-0000-0000-0000000000a1', false);
insert into public.resident_hold_event (resident_id, status) values ('00000000-0000-0000-0000-000000000002', 'active');
reset role; select set_config('test.uid','', false);
