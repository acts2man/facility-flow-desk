-- Behaviour proof for 20261231162000 (My Profile part 2). Runs after 01_behaviour.sql on the
-- same throwaway cluster, so its people and links exist. Every check is an assert.
\set ON_ERROR_STOP 1
create function pg_temp.as_user(u uuid) returns void language sql as $$
  select set_config('request.jwt.claim.sub', coalesce(u::text, ''), false) $$;

-- people: c1 office worker (calendar seat, payee only), c2 caregiver (staff + payee, not a seat),
-- c3 executive (seat, may set the make-up rule), c4 login with no link
insert into public.user_profile (id, email, first_name, last_name, is_active, acct) values
  ('00000000-0000-0000-0000-0000000000c1', 'off@x.test', 'Ofe', 'Worker', true, false),
  ('00000000-0000-0000-0000-0000000000c2', 'care@x.test', 'Cara', 'Giver', true, false),
  ('00000000-0000-0000-0000-0000000000c3', 'exec@x.test', 'Eve', 'Exec', true, true),
  ('00000000-0000-0000-0000-0000000000c4', 'none@x.test', 'No', 'Link', true, false);
insert into public.fx_role values ('00000000-0000-0000-0000-0000000000c1', 'office_manager'),
  ('00000000-0000-0000-0000-0000000000c2', 'caregiver'), ('00000000-0000-0000-0000-0000000000c3', 'executive_director'),
  ('00000000-0000-0000-0000-0000000000ad', 'app_manager');
insert into public.staff (id, first_name, last_name, status) values ('30000000-0000-0000-0000-0000000000c2', 'Cara', 'Giver', 'active');
insert into public.vendor (id, name, staff_id) values
  ('40000000-0000-0000-0000-0000000000c1', 'Ofe Worker', null),
  ('40000000-0000-0000-0000-0000000000c2', 'Cara Giver', '30000000-0000-0000-0000-0000000000c2'),
  ('40000000-0000-0000-0000-0000000000c3', 'Eve Exec', null);
insert into public.my_profile_link (user_id, vendor_id, staff_id, linked_by) values
  ('00000000-0000-0000-0000-0000000000c1', '40000000-0000-0000-0000-0000000000c1', null, '00000000-0000-0000-0000-0000000000ad'),
  ('00000000-0000-0000-0000-0000000000c2', '40000000-0000-0000-0000-0000000000c2', '30000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000ad'),
  ('00000000-0000-0000-0000-0000000000c3', '40000000-0000-0000-0000-0000000000c3', null, '00000000-0000-0000-0000-0000000000ad');
insert into public.training_module values ('orient', 'onboarding', 'Orientation');
insert into public.staff_training_entry (staff_id, kind, module_key, entry_date, hours, voided_at) values
  ('30000000-0000-0000-0000-0000000000c2', 'onboarding', 'orient', date '2026-11-02', 2, null),
  ('30000000-0000-0000-0000-0000000000c2', 'onboarding', 'orient', date '2026-11-03', 2, now());

-- 1. closed tables, signed-in-only functions, helpers for nobody
do $$ begin
  assert (select relrowsecurity from pg_class where oid='public.my_profile_start_date'::regclass), 'rls start';
  assert (select relrowsecurity from pg_class where oid='public.my_profile_days_off'::regclass), 'rls days';
  assert (select relrowsecurity from pg_class where oid='public.my_profile_setting'::regclass), 'rls setting';
  assert not has_table_privilege('authenticated','public.my_profile_start_date','select'), 'auth start';
  assert not has_table_privilege('authenticated','public.my_profile_days_off','select'), 'auth days';
  assert not has_table_privilege('authenticated','public.my_profile_setting','update'), 'auth setting';
  assert not has_function_privilege('anon','public.my_profile_extras()','execute'), 'anon extras';
  assert not has_function_privilege('anon','public.my_profile_report_unavailable(date,date,text,text)','execute'), 'anon report';
  assert not has_function_privilege('anon','public.my_profile_office_list()','execute'), 'anon office';
  assert has_function_privilege('authenticated','public.my_profile_extras()','execute'), 'auth extras';
  assert not has_function_privilege('authenticated','public.my_profile__work_days(date,date)','execute'), 'helper days';
  assert not has_function_privilege('authenticated','public.my_profile__display_name(uuid)','execute'), 'helper name';
  raise notice 'PASS P2-1 closed by default';
end $$;

-- 2. no link: nothing shown, nothing written
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c4');
do $$ begin
  assert public.my_profile_extras() = '{"linked": false}'::jsonb, 'unlinked extras';
  assert public.my_profile_propose_start_date(date '2025-03-01')->>'error' = 'not_linked', 'unlinked propose';
  assert public.my_profile_report_unavailable(public.my_profile__today(), public.my_profile__today(), 'sick')->>'error' = 'not_linked', 'unlinked report';
  raise notice 'PASS P2-2 no link, nothing shown';
end $$;

-- 3. start date: propose, waits, office confirms (never their own), alert opened then closed
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
do $$ declare r jsonb; begin
  assert public.my_profile_propose_start_date(date '1980-01-01')->>'error' = 'bad_start_date', 'too old';
  assert (public.my_profile_propose_start_date(date '2025-03-01')->>'ok')::boolean, 'propose';
  r := public.my_profile_extras()->'start_date';
  assert (r->>'waiting')::boolean and r->>'proposed_on' = '2025-03-01' and r->>'confirmed_on' is null, 'waiting ' || r;
  assert exists (select 1 from public.system_alert where context_key = 'my_profile_start_date:40000000-0000-0000-0000-0000000000c1' and resolved_at is null), 'alert open';
  begin perform public.my_profile_office_list(); assert false, 'non-admin office list';
  exception when insufficient_privilege then null; end;
  raise notice 'PASS P2-3a start date proposed, waits for the office';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c3');
do $$ declare r jsonb; begin
  assert public.my_profile_confirm_start_date('40000000-0000-0000-0000-0000000000c3')->>'error' = 'own_login', 'own login';
  assert (public.my_profile_confirm_start_date('40000000-0000-0000-0000-0000000000c1')->>'ok')::boolean, 'confirm';
  assert not exists (select 1 from public.system_alert where context_key = 'my_profile_start_date:40000000-0000-0000-0000-0000000000c1' and resolved_at is null), 'alert closed';
  assert (select confirmed_on from public.my_profile_start_date where vendor_id = '40000000-0000-0000-0000-0000000000c1') = date '2025-03-01', 'confirmed date';
  raise notice 'PASS P2-3b office confirmed, alert closed';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
do $$ declare r jsonb; begin
  r := public.my_profile_extras()->'start_date';
  assert not (r->>'waiting')::boolean and r->>'confirmed_on' = '2025-03-01' and r->>'proposed_on' is null, 'after confirm ' || r;
end $$;

-- 4. days off: hidden until the office sets a number; used = weekdays not holidays; make-up rule is a setting
do $$ begin
  assert public.my_profile_extras()->'days_off' = 'null'::jsonb, 'hidden without allowance';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c3');
do $$ begin
  assert public.my_profile_set_days_off('40000000-0000-0000-0000-0000000000c1', 10.3)->>'error' = 'bad_days_off', 'half days only';
  assert (public.my_profile_set_days_off('40000000-0000-0000-0000-0000000000c1', 10)->>'ok')::boolean, 'set days';
end $$;
-- a Mon-Sun week inside this year, with one holiday on its Wednesday: 4 work days
insert into public.holidays select (date_trunc('week', date_trunc('year', public.my_profile__today()) + interval '14 days') + interval '2 days')::date, 'test';
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
do $$ declare mon date := (date_trunc('week', date_trunc('year', public.my_profile__today()) + interval '14 days'))::date; d jsonb; begin
  insert into public.calendar_block (user_id, starts_on, ends_on, reason) values ('00000000-0000-0000-0000-0000000000c1', mon, mon + 6, 'vacation');
  -- an overlapping block counts once
  insert into public.calendar_block (user_id, starts_on, ends_on, reason) values ('00000000-0000-0000-0000-0000000000c1', mon + 1, mon + 3, 'sick');
  -- a future block is planned, not used
  insert into public.calendar_block (user_id, starts_on, ends_on, reason) values ('00000000-0000-0000-0000-0000000000c1', public.my_profile__today() + 400, public.my_profile__today() + 401, 'vacation');
  insert into public.calendar_block (user_id, starts_on, ends_on, reason, cancelled_at) values ('00000000-0000-0000-0000-0000000000c1', mon + 7, mon + 8, 'vacation', now());
  d := public.my_profile_extras()->'days_off';
  assert (d->>'used')::int = 4 and (d->>'planned')::int = 0 and (d->>'left')::numeric = 6 and d->>'make_up_deadline' is null, 'days off ' || d;
  begin perform public.my_profile_set_make_up_deadline('same_pay_period'); assert false, 'office worker set rule';
  exception when insufficient_privilege then null; end;
  raise notice 'PASS P2-4a days off counted, rule not set yet';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000ad');
do $$ begin
  assert (public.my_profile_set_make_up_deadline('same_pay_period')->>'ok')::boolean, 'app_manager sets the rule';
  assert public.my_profile_set_make_up_deadline('next_year')->>'error' = 'bad_setting', 'bad value';
  assert (select value from public.my_profile_setting where key = 'make_up_deadline') = 'same_pay_period', 'rule set';
  perform public.my_profile_set_make_up_deadline(null);
  assert (select value from public.my_profile_setting where key = 'make_up_deadline') is null, 'rule cleared';
  raise notice 'PASS P2-4b make-up rule is a setting, executives only';
end $$;

-- 5. report unavailability: seat -> calendar block + scheduler alert (no reason in it); caregiver -> existing notice queue
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
do $$ declare r jsonb; t date := public.my_profile__today(); a record; begin
  assert public.my_profile_report_unavailable(t + 5, t + 4, 'sick')->>'error' = 'bad_dates', 'backwards';
  assert public.my_profile_report_unavailable(t + 5, t + 6, 'party')->>'error' = 'bad_reason', 'reason';
  r := public.my_profile_report_unavailable(t + 5, t + 6, 'sick', 'flu shot');
  assert r->>'route' = 'calendar', 'route ' || r;
  assert exists (select 1 from public.calendar_block where id = (r->>'id')::uuid and user_id = auth.uid() and reason = 'sick'), 'block';
  select * into a from public.system_alert where context_key = 'my_profile_unavailable:' || (r->>'id');
  assert a.resolved_at is null and a.description not ilike '%sick%' and a.description not ilike '%flu%', 'alert ' || a.description;
  assert jsonb_array_length(public.my_profile_extras()->'unavailability'->'upcoming') = 2, 'upcoming (plus the far-future block)';
  assert (public.my_profile_cancel_unavailable((r->>'id')::uuid)->>'ok')::boolean, 'cancel';
  assert (select resolved_at from public.system_alert where context_key = 'my_profile_unavailable:' || (r->>'id')) is not null, 'alert resolved';
  assert jsonb_array_length(public.my_profile_extras()->'unavailability'->'upcoming') = 1, 'only the far-future block left';
  raise notice 'PASS P2-5a calendar seat: block + scheduler alert, cancel clears both';
end $$;
-- someone else cannot cancel another person's block
do $$ declare b uuid; begin
  insert into public.calendar_block (user_id, starts_on, ends_on, reason) values ('00000000-0000-0000-0000-0000000000c3', current_date, current_date, 'other') returning id into b;
  assert public.my_profile_cancel_unavailable(b)->>'error' = 'cannot_cancel', 'cross cancel';
  assert (select cancelled_at from public.calendar_block where id = b) is null, 'untouched';
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c2');
do $$ declare r jsonb; t date := public.my_profile__today(); begin
  r := public.my_profile_report_unavailable(t + 2, t + 2, 'sick', 'doctor visit');
  assert r->>'route' = 'caregiver_notice', 'cg route ' || r;
  assert exists (select 1 from public.time_off where id = (r->>'id')::uuid and staff_id = '30000000-0000-0000-0000-0000000000c2'
                   and status = 'requested' and requested_via = 'my_profile' and reason = 'not_available' and note is null), 'notice carries no reason or note';
  assert not exists (select 1 from public.calendar_block where user_id = auth.uid()), 'no calendar block for a caregiver';
  update public.time_off set status = 'approved' where id = (r->>'id')::uuid;
  assert public.my_profile_cancel_unavailable((r->>'id')::uuid)->>'error' = 'cannot_cancel', 'answered notice stays';
  for i in 1..5 loop perform public.my_profile_report_unavailable(t + 10 + i, t + 10 + i, 'personal'); end loop;
  assert public.my_profile_report_unavailable(t + 30, t + 30, 'personal')->>'error' = 'too_many_notices', 'capped';
  raise notice 'PASS P2-5b caregiver: existing notice queue, no reason or note, capped';
end $$;

-- 6. my trainings: own entries only, voided left out; no staff record -> null
do $$ declare tr jsonb; begin
  tr := public.my_profile_extras()->'trainings';
  assert jsonb_array_length(tr) = 1 and tr->0->>'title' = 'Orientation', 'trainings ' || tr;
end $$;
select pg_temp.as_user('00000000-0000-0000-0000-0000000000c1');
do $$ begin
  assert public.my_profile_extras()->'trainings' = 'null'::jsonb, 'no staff record';
  raise notice 'PASS P2-6 my trainings';
end $$;
select 'ALL PASS PART 2';
