-- Cast for the walkthrough photos / food / monthly proof, on a throwaway cluster. Nothing here runs on live.
-- One overseer at one home (the photo-rule cast), the items the migration edits (copied from live 2026-12-30: same codes,
-- sections, sorts and settings), and two stand-ins for live helpers that are not in the base build.
\i :fixdir/../walkthrough_photo_rule/00_fixture.sql

-- The base build predates the room-by-room sections: put in live's section CHECK (read 2026-12-30), word for word.
alter table public.walkthrough_item drop constraint if exists walkthrough_item_section_check;
alter table public.walkthrough_item add constraint walkthrough_item_section_check check (section = any (array['physical_plant', 'forms',
  'resident_care', 'resident_check', 'room_sheet', 'exterior', 'bathrooms', 'bedroom_1', 'bedroom_10', 'bedroom_2', 'bedroom_3', 'bedroom_4',
  'bedroom_5', 'bedroom_6', 'bedroom_7', 'bedroom_8', 'bedroom_9', 'compliance', 'exterior_front', 'exterior_rear', 'garage', 'hallways',
  'kitchen_dining', 'laundry', 'living_room', 'living_room_2', 'staff_room', 'toxins']));

-- Answer / walkthrough columns added by later migrations (types as live, read 2026-12-30).
alter table public.walkthrough_answer add column if not exists fix_by text;
alter table public.walkthrough_answer add column if not exists fix_due date;
alter table public.walkthrough_answer add column if not exists form_issue text;
alter table public.walkthrough add column if not exists caregiver_extras jsonb not null default '[]'::jsonb;

insert into public.walkthrough_item (code, section, section_label, sort, label, category, photo_requirement, per_resident, bucket, check_text, active) values
  ('P25',      'kitchen_dining', 'Kitchen and Dining Room', 1240, 'Food supply', 'shopping', 'optional', false, 'licensing_compliance', 'Old hint.', true),
  ('P37',      'bathrooms',      'Bathrooms',               1400, 'Linen supply', 'shopping', 'optional', false, 'licensing_compliance', 'Old hint.', true),
  ('P32',      'living_room',    'Living Room',             1702, 'Make sure there is a designated activity area with supplies', 'shopping', 'optional', false, 'other', null, true),
  ('LR08',     'living_room',    'Living Room',             1710, 'Activities: area and supplies ready for residents', 'shopping', 'optional', false, 'other', null, true),
  ('B0108',    'bedroom_1',      'Bedroom 1',               1538, 'Enough linens, pillowcases and blankets', 'shopping', 'optional', false, 'other', 'Look at it in person. House standard.', true),
  ('B1008',    'bedroom_10',     'Bedroom 10',              1638, 'Enough linens, pillowcases and blankets', 'shopping', 'optional', false, 'other', 'Look at it in person. House standard.', true),
  ('F01-601',  'forms', 'Forms', 2612, 'LIC 601',  'files', 'optional', true, 'licensing_compliance', 'Look in the resident''s binder. Rule: 22 CCR 87506. Unchecked against official text.', true),
  ('F01-602',  'forms', 'Forms', 2613, 'LIC 602',  'files', 'optional', true, 'licensing_compliance', 'Look in the resident''s binder.', true),
  ('F01-603A', 'forms', 'Forms', 2614, 'LIC 603A', 'files', 'optional', true, 'licensing_compliance', 'Look in the resident''s binder.', true),
  ('F01-625',  'forms', 'Forms', 2615, 'LIC 625',  'files', 'optional', true, 'licensing_compliance', 'Look in the resident''s binder.', true),
  ('F01-PUB325','forms','Forms', 2622, 'PUB 325',  'files', 'optional', true, 'licensing_compliance', 'Look in the resident''s binder.', true),
  ('F02-ID',   'forms', 'Forms', 2625, 'ID',       'files', 'optional', true, 'licensing_compliance', null, true)
on conflict (code) do nothing;

-- Stand-in for the live helper (20261117180100): only the cadence the generator asks for.
create or replace function public.recurring_task_occurs_on(p_cadence text, p_weekday int, p_month_day int, p_date date, p_rule text default 'next')
returns boolean language sql stable as $$
  select p_cadence = 'monthly_first_work_day' and public.is_work_day(p_date)
     and not exists (select 1 from generate_series(date_trunc('month', p_date)::date, p_date - 1, interval '1 day') g(d)
                      where public.is_work_day(g.d::date));
$$;

-- Stand-in for the live helper (20261207051500): her homes from user_facility_access.
create or replace function public.overseer__duty_homes(p_user uuid)
returns table (facility_id uuid, home_number text, home_name text) language sql stable as $$
  select f.id, f.home_number, f.name from public.user_facility_access a join public.facility f on f.id = a.facility_id
   where a.user_id = p_user and f.status = 'active' and f.facility_type = 'main';
$$;
insert into public.holidays (holiday_date) values ('2027-01-01') on conflict do nothing;
