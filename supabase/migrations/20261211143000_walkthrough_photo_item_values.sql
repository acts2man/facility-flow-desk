-- Walkthrough photos: which items need one. DATA ONLY - seven rows of public.walkthrough_item, one column.
-- Owner decision (Troy, 2026-12-11). Needs the third setting from 20261211141500_walkthrough_photo_required_if_problem,
-- so that migration must be applied first (its CHECK is what allows 'required_if_problem' at all).
--
-- ALWAYS a photo ('required' - every answer but N/A):
--   P21  Hot water temperature between 105-120 degrees
--   P22  Fridge temperature 40 degrees (or below) and freezer 0 degrees
--   P39  Has the landscaper been onsite within the last week?
--
-- A photo ONLY when the answer is Needs attention or Not met ('required_if_problem'):
--   P18  EXIT signs at all exit doors
--   P33  Smoke detectors are functioning properly (check)
--   P34  All furniture and fixtures are in good repair (check all common areas ...)
--   P40  Are heat, air conditioning, plumbing, electrical, water and gas all working?
--
-- LEFT 'optional' on purpose, and checked below so a future edit cannot move them by accident:
--   P14  Check home phone to make sure it's working
--   P19  Door chimes working properly at all exits
-- Every other item is left exactly as it is.
--
-- It changes no schema, no function, no trigger, no policy, no grant and no other table or row. It writes one column of
-- seven rows and nothing else.
--
-- It REFUSES TO RUN (and rolls the deploy back) if any of the nine codes above is missing, inactive, or no longer carries
-- the label this migration was written against - which is the "stop if one differs" check, made by the database rather
-- than by whoever reads the file. It also refuses unless it updated exactly 3 + 4 = 7 rows and the table then holds
-- exactly those seven non-optional items.
--
-- Re-running is safe: it writes the same seven values again, so the row counts are the same the second time.
-- Rollback: supabase/rollbacks/ (outside supabase/migrations on purpose).

do $pv$
declare
  n_req integer;
  n_ifp integer;
  bad   text;
  have  text;
begin
  -- 1. the nine items are what this migration was written against
  select string_agg(x.code || ': ' || x.why, '; ' order by x.code) into bad
  from (
    select c.code,
           case when i.id is null       then 'no such item'
                when not i.active       then 'the item is not active'
                when i.label <> c.label then 'the label is now "' || i.label || '"'
           end as why
    from (values
      ('P14', 'Check home phone to make sure it''s working'),
      ('P18', 'EXIT signs at all exit doors'),
      ('P19', 'Door chimes working properly at all exits'),
      ('P21', 'Hot water temperature between 105-120 degrees'),
      ('P22', 'Fridge temperature 40 degrees (or below) and freezer 0 degrees'),
      ('P33', 'Smoke detectors are functioning properly (check)'),
      ('P34', 'All furniture and fixtures are in good repair (check all common areas including living room, kitchen, dining room, bedrooms, outdoor furniture, bathroom)'),
      ('P39', 'Has the landscaper been onsite within the last week?'),
      ('P40', 'Are heat, air conditioning, plumbing, electrical, water and gas all working?')
    ) c(code, label)
    left join public.walkthrough_item i on i.code = c.code
  ) x
  where x.why is not null;
  if bad is not null then
    raise exception 'walkthrough photo item values: refusing to run. These items are not what this migration was written against - %', bad;
  end if;

  -- 2. a photo on every answer but N/A
  update public.walkthrough_item set photo_requirement = 'required'
   where code in ('P21', 'P22', 'P39');
  get diagnostics n_req = row_count;

  -- 3. a photo only when the answer is a problem
  update public.walkthrough_item set photo_requirement = 'required_if_problem'
   where code in ('P18', 'P33', 'P34', 'P40');
  get diagnostics n_ifp = row_count;

  if n_req <> 3 or n_ifp <> 4 then
    raise exception 'walkthrough photo item values: expected to update exactly 3 + 4 = 7 rows, updated % + % = %', n_req, n_ifp, n_req + n_ifp;
  end if;

  -- 4. the table now holds exactly those seven, and the two Troy named stay optional
  select string_agg(code || '=' || photo_requirement, ',' order by code) into have
    from public.walkthrough_item where photo_requirement <> 'optional';
  if have is distinct from 'P18=required_if_problem,P21=required,P22=required,P33=required_if_problem,P34=required_if_problem,P39=required,P40=required_if_problem' then
    raise exception 'walkthrough photo item values: the non-optional items are not the expected seven - %', coalesce(have, '(none)');
  end if;

  select string_agg(code || '=' || photo_requirement, ',' order by code) into have
    from public.walkthrough_item where code in ('P14', 'P19');
  if have <> 'P14=optional,P19=optional' then
    raise exception 'walkthrough photo item values: P14 and P19 must stay optional, found %', have;
  end if;
end $pv$;
