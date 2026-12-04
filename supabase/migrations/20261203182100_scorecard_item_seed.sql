-- Scorecard item seed (stamp 20261203182100, after the scorecard core 20261203182000): 21 items and 26 walkthrough source links. Data only; no table, function or grant.
-- Needs the S3a tables: scorecard_item, scorecard_item_source.
-- 21 items approved: Resident 7 + Facility 6 + Staff 8. The notes box is NOT a row here; it is the notes column on each scorecard.
-- Edit (a): RES-7 has no walkthrough overlaps (rating only). Edit (b): STF-3 starts_na = true (per-item setting the overseer can change).
-- FAC-1 has no row in scorecard_item_source here: its source is P39 (S2c, optional). v2: the F03 links are gone from FAC-4 and STF-4; STF-4 now has no walkthrough source.

insert into public.scorecard_item (code, scorecard, sort, label, kind, starts_na)
values
  ('RES-1', 'resident', 10, 'Are residents'' daily chores, personal care and activity needs completed? Review daily care notes and check resident rooms.', 'rated', false),
  ('RES-2', 'resident', 20, 'Are residents appropriately groomed and dressed? Clean clothes, hair taken care of, etc.', 'rated', false),
  ('RES-3', 'resident', 30, 'Are residents participating in daily social and physical activities?', 'rated', false),
  ('RES-4', 'resident', 40, 'Are residents receiving daily meals and snacks? (meals 3 times a day, 3 snacks a day)', 'rated', false),
  ('RES-5', 'resident', 50, 'Do any residents have behavioral changes or concerns needing attention?', 'rated', false),
  ('RES-6', 'resident', 60, 'How do residents get along with staff and the administrator?', 'rated', false),
  ('RES-7', 'resident', 70, 'Rate clients'' overall health (1-10, 10 = best).', 'rating_only', false),
  ('FAC-1', 'facility', 10, 'Front and back yard landscape looks presentable for visitors; grass watered consistently.', 'rated', false),
  ('FAC-2', 'facility', 20, 'Essential visitors and residents are properly signing in and out, completed properly with dates and signatures.', 'rated', false),
  ('FAC-3', 'facility', 30, 'Common areas are clean, decluttered, odor-free, dusted, organized and plants watered: kitchen/dining, living, bathrooms, bedrooms, laundry, garage.', 'rated', false),
  ('FAC-4', 'facility', 40, 'Medications, toxins, detergents, hygiene supplies, sharps and other hazardous items are properly locked. Check drawers, closets and cabinets. Make sure that sharps and cleaning supplies are not locked in the same place.', 'rated', false),
  ('FAC-5', 'facility', 50, 'Floors are not sticky or dirty; grout is detailed and clean.', 'rated', false),
  ('FAC-6', 'facility', 60, 'Rate overall health of facility (1-10, 10 = best).', 'rating_only', false),
  ('STF-1', 'staff', 10, 'Staff know how to professionally greet visitors at the door.', 'rated', false),
  ('STF-2', 'staff', 20, 'Staff follow dress code and look professional; closed-toe shoes.', 'rated', false),
  ('STF-3', 'staff', 30, 'Staff sign timesheets LIVE; timesheets are correct, legible and printed for payroll.', 'rated', true),
  ('STF-4', 'staff', 40, 'Staff complete tasks on task sheets, sign MARs, store medications properly and communicate with management.', 'rated', false),
  ('STF-5', 'staff', 50, 'Staff can cook a balanced, delicious and presentable meal.', 'rated', false),
  ('STF-6', 'staff', 60, 'Staff implement daily exercise and activities and build relationships with clients.', 'rated', false),
  ('STF-7', 'staff', 70, 'Staff communicate with administrator, family members and others professionally (verbal and written).', 'rated', false),
  ('STF-8', 'staff', 80, 'Rate staff overall health (1-10, 10 = best).', 'rating_only', false)
on conflict (code) do nothing;

insert into public.scorecard_item_source (scorecard_item_code, walkthrough_item_code)
values
  ('RES-1', 'F06'),
  ('RES-1', 'C03'),
  ('RES-1', 'C07'),
  ('RES-2', 'C04'),
  ('RES-2', 'R01'),
  ('RES-2', 'R02'),
  ('RES-3', 'C08'),
  ('RES-4', 'C09'),
  ('RES-4', 'C14'),
  ('RES-5', 'F06'),
  ('RES-5', 'R04'),
  ('RES-6', 'C13'),
  ('RES-6', 'R05'),
  ('FAC-2', 'P20'),
  ('FAC-3', 'C07'),
  ('FAC-3', 'P34'),
  ('FAC-3', 'P36'),
  ('FAC-4', 'P27'),
  ('FAC-4', 'P28'),
  ('FAC-5', 'C07'),
  ('STF-3', 'F05'),
  ('STF-5', 'C09'),
  ('STF-6', 'C08'),
  ('STF-6', 'C13'),
  ('STF-7', 'C12')
on conflict do nothing;

-- PART 2: the scorecard link (needs the S3a tables)
insert into public.scorecard_item_source (scorecard_item_code, walkthrough_item_code) values ('FAC-1', 'P39') on conflict do nothing;
