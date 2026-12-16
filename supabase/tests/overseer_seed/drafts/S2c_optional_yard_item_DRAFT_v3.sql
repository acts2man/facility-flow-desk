-- DRAFT v3 (2026-12-03, unchanged from v2 apart from this line). NOT RUN. OPTIONAL: the owner accepts or rejects this whole file. If rejected, FAC-1 stays without a walkthrough source until the room sheet exists.
-- Label wording is the owner's (2026-12-02): Has the landscaper been onsite within the last week? The one-sentence hint, the P39 code and the sort number are mine (INFERRED).
-- looks_like and then_text are left empty on purpose (one plain sentence only). The task still goes to Maintenance because the category is maintenance.
-- Part 1 goes with the S2 walkthrough seed. Part 2 goes with the S2 scorecard seed.

-- PART 1: the item
insert into public.walkthrough_item
  (code, section, section_label, sort, label, category, ask_urgent, photo_requirement, find_it_first, per_resident, force_urgent, bucket, looks_like, check_text, then_text)
values
  ('P39', 'physical_plant', 'Physical Plant', 390, 'Has the landscaper been onsite within the last week?', 'maintenance', false, 'optional', false, false, false, 'other', null, 'Ask staff or check the landscaper''s visit record. House standard.', null)
on conflict (code) do nothing;

-- PART 2: the scorecard link (needs the S3a tables)
insert into public.scorecard_item_source (scorecard_item_code, walkthrough_item_code) values ('FAC-1', 'P39') on conflict do nothing;
