-- Synthetic data for scripts/verify-birthday-heads-up-sql.sh. Fictional people, fixed ids. Never run on live.
-- Week under test: today = Mon 2026-12-07 -> list covers Mon 2026-12-14 .. Sun 2026-12-20, due Fri 2026-12-11.
\set ON_ERROR_STOP on

insert into public.llc (llc_id, name) values ('LLC-A', 'Alpha Care LLC'), ('LLC-B', 'Beta Care LLC');

-- people ----------------------------------------------------------------------------------------
insert into public.user_profile (id, email, first_name, last_name, is_active, exclude_from_task_assignment, created_at) values
  ('b0000000-0000-0000-0000-000000000001', 'mgr@example.test',      'Mia',   'Manager',  true,  false, now() - interval '30 days'),
  ('b0000000-0000-0000-0000-000000000002', 'rsc@example.test',      'Rita',  'Services', true,  false, now()),
  ('b0000000-0000-0000-0000-000000000003', 'teamlead@example.test', 'Tara',  'Lead',     true,  false, now()),
  ('b0000000-0000-0000-0000-000000000011', 'o1@example.test',       'One',   'Overseer', true,  false, now()),
  ('b0000000-0000-0000-0000-000000000012', 'o2@example.test',       'Two',   'Overseer', true,  false, now()),
  ('b0000000-0000-0000-0000-000000000013', 'o3@example.test',       'Three', 'Overseer', true,  false, now()),
  ('b0000000-0000-0000-0000-000000000014', 'o4@example.test',       'Four',  'Overseer', true,  true,  now()),   -- excluded from task assignment
  ('b0000000-0000-0000-0000-000000000015', 'o5@example.test',       'Five',  'Overseer', false, false, now()),   -- inactive login
  ('b0000000-0000-0000-0000-000000000016', 'o6@example.test',       'Six',   'Overseer', true,  false, now()),   -- homes, no birthdays that week
  ('b0000000-0000-0000-0000-000000000017', 'o7@example.test',       'Seven', 'Overseer', true,  false, now()),   -- older second role row
  ('b0000000-0000-0000-0000-000000000018', 'o8@example.test',       'Eight', 'Overseer', true,  false, now());   -- no home access rows at all

insert into public.functional_assignment (user_email, assigned_role, created_at) values
  ('mgr@example.test',      'app_manager',                   now() - interval '30 days'),
  ('rsc@example.test',      'resident_services_coordinator', now()),
  ('teamlead@example.test', 'compliance_manager',            now()),
  ('o1@example.test', 'home_overseer', now()), ('o2@example.test', 'home_overseer', now()),
  ('o3@example.test', 'home_overseer', now()), ('o4@example.test', 'home_overseer', now()),
  ('o5@example.test', 'home_overseer', now()), ('o6@example.test', 'home_overseer', now()),
  ('o7@example.test', 'executive_director', now() - interval '2 days'),  -- the OLDER row is another role
  ('o7@example.test', 'home_overseer',       now()),
  ('o8@example.test', 'home_overseer', now());

-- homes -----------------------------------------------------------------------------------------
insert into public.facility (id, name, home_number, facility_type, llc_id, status) values
  ('f0000000-0000-0000-0000-000000000010', '#10 Ten',            '10', 'main',           'LLC-A', 'active'),
  ('f0000000-0000-0000-0000-000000000011', '#11 Eleven',         '11', 'main',           'LLC-A', 'active'),
  ('f0000000-0000-0000-0000-000000000020', '#20 Twenty',         '20', 'main',           'LLC-B', 'active'),
  ('f0000000-0000-0000-0000-000000000030', '#30 Thirty',         '30', 'main',           'LLC-A', 'active'),   -- nobody's overseer home
  ('f0000000-0000-0000-0000-000000000090', '#90 Bed lease',      '90', 'bed_lease',      'LLC-A', 'active'),
  ('f0000000-0000-0000-0000-000000000091', '#91 Room and board', '91', 'room_and_board', 'LLC-A', 'active'),
  ('f0000000-0000-0000-0000-000000000040', '#40 Closed',         '40', 'main',           'LLC-A', 'inactive'),
  ('f0000000-0000-0000-0000-000000000050', 'No number',          null, 'main',           'LLC-A', 'active'),
  ('f0000000-0000-0000-0000-00000000006a', '#60 Sixty A',        '60', 'main',           'LLC-A', 'active'),
  ('f0000000-0000-0000-0000-00000000006b', '#60 Sixty B',        '60', 'main',           'LLC-B', 'active'),   -- SAME number as the one above
  ('f0000000-0000-0000-0000-000000000070', '#70 Seventy',        '70', 'main',           'LLC-A', 'active');
insert into public.room (id, facility_id, room_number) select gen_random_uuid(), id, '1' from public.facility;
insert into public.bed  (id, room_id, bed_label)       select gen_random_uuid(), id, 'A' from public.room;

-- who may see which home (some by id, one by email only) ------------------------------------------
insert into public.user_facility_access (user_id, user_email, facility_id) values
  ('b0000000-0000-0000-0000-000000000011', 'o1@example.test', 'f0000000-0000-0000-0000-000000000010'),
  (null,                                   'o1@example.test', 'f0000000-0000-0000-0000-000000000011'),   -- email-only row
  ('b0000000-0000-0000-0000-000000000011', 'o1@example.test', 'f0000000-0000-0000-0000-000000000090'),   -- bed lease
  ('b0000000-0000-0000-0000-000000000011', 'o1@example.test', 'f0000000-0000-0000-0000-000000000040'),   -- closed
  ('b0000000-0000-0000-0000-000000000011', 'o1@example.test', 'f0000000-0000-0000-0000-000000000050'),   -- no number
  ('b0000000-0000-0000-0000-000000000012', 'o2@example.test', 'f0000000-0000-0000-0000-000000000020'),
  ('b0000000-0000-0000-0000-000000000013', 'o3@example.test', 'f0000000-0000-0000-0000-00000000006a'),
  ('b0000000-0000-0000-0000-000000000014', 'o4@example.test', 'f0000000-0000-0000-0000-000000000010'),
  ('b0000000-0000-0000-0000-000000000015', 'o5@example.test', 'f0000000-0000-0000-0000-000000000010'),
  ('b0000000-0000-0000-0000-000000000016', 'o6@example.test', 'f0000000-0000-0000-0000-000000000070'),
  ('b0000000-0000-0000-0000-000000000017', 'o7@example.test', 'f0000000-0000-0000-0000-000000000011');

-- residents (last name = which trap it is) --------------------------------------------------------
create function pg_temp.place(p_first text, p_last text, p_dob date, p_home uuid,
                              p_status text default 'active', p_deleted boolean default false,
                              p_placement text default null, p_assignment text default 'active') returns void
language plpgsql as $$
declare v_res uuid := gen_random_uuid(); v_bed uuid;
begin
  insert into public.resident (id, first_name, last_name, date_of_birth, status, is_soft_deleted, placement_type)
  values (v_res, p_first, p_last, p_dob, p_status, p_deleted, p_placement);
  select b.id into v_bed from public.bed b join public.room r on r.id = b.room_id where r.facility_id = p_home limit 1;
  insert into public.assignment (resident_id, bed_id, status, start_date) values (v_res, v_bed, p_assignment, date '2026-01-01');
end $$;

select pg_temp.place('Ann',   'Aldrin', date '1940-12-14', 'f0000000-0000-0000-0000-000000000010');          -- IN: Monday, home 10
select pg_temp.place('Bob',   'Barker', date '1935-12-20', 'f0000000-0000-0000-0000-000000000011');          -- IN: Sunday, home 11
select pg_temp.place('Cy',    'Carver', date '1950-12-21', 'f0000000-0000-0000-0000-000000000011');          -- out: the Monday AFTER
select pg_temp.place('Di',    'Dunn',   date '1945-12-13', 'f0000000-0000-0000-0000-000000000011');          -- out: the Sunday BEFORE
select pg_temp.place('Ed',    'Evers',  date '1942-12-15', 'f0000000-0000-0000-0000-000000000011', 'active', false, 'bed_lease');  -- bed-lease resident
select pg_temp.place('Flo',   'Finch',  date '1942-12-16', 'f0000000-0000-0000-0000-000000000011', 'discharged');                 -- discharged
select pg_temp.place('Gus',   'Gray',   date '1942-12-16', 'f0000000-0000-0000-0000-000000000011', 'active', true);               -- soft-deleted
select pg_temp.place('Hal',   'Holt',   date '1942-12-15', 'f0000000-0000-0000-0000-000000000030');          -- a home no overseer covers
select pg_temp.place('Ida',   'Ives',   date '1942-12-15', 'f0000000-0000-0000-0000-000000000090');          -- bed-lease HOME
select pg_temp.place('Jay',   'Jett',   date '1942-12-15', 'f0000000-0000-0000-0000-000000000091');          -- room-and-board HOME
select pg_temp.place('Kit',   'Kane',   date '1942-12-15', 'f0000000-0000-0000-0000-000000000040');          -- closed home
select pg_temp.place('Liz',   'Lowe',   date '1942-12-15', 'f0000000-0000-0000-0000-000000000050');          -- home with no number
select pg_temp.place('Mia',   'Moss',   date '1938-12-18', 'f0000000-0000-0000-0000-000000000020');          -- IN for o2, home 20
select pg_temp.place('Ned',   'Nash',   date '1942-12-17', 'f0000000-0000-0000-0000-00000000006a');          -- home number shared -> left out
select pg_temp.place('Oli',   'Ogden',  date '1942-12-17', 'f0000000-0000-0000-0000-00000000006b');          -- the OTHER home with number 60
select pg_temp.place('Pam',   'Pratt',  date '1944-02-29', 'f0000000-0000-0000-0000-000000000010');          -- Feb 29 -> Feb 28 in 2027
select pg_temp.place('Quin',  'Quill',  date '1941-01-01', 'f0000000-0000-0000-0000-000000000010');          -- week crossing the new year
select pg_temp.place('Ray',   'Ross',   date '1940-12-25', 'f0000000-0000-0000-0000-000000000070');          -- home 70, a different week
select pg_temp.place('Sue',   'Stone',  date '1942-12-15', 'f0000000-0000-0000-0000-000000000010', 'active', false, null, 'ended');  -- no active assignment

-- The existing report's own assignees: RSC + Team Lead by role, and o1 as an extra (so one overseer ALSO has a report task).
update public.app_config set value = 'o1@example.test' where key = 'birthday_report_extra_assignees';
