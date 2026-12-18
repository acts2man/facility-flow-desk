-- Owner decisions, 2026-12-18 (Troy, after testing the walkthrough):
--
-- 1. "All maintenance items require a photo if they are not met or needs assistance. If they are met, we do not need a photo."
--    Every active maintenance item gets photo_requirement = 'required_if_problem' (photo needed only on Needs attention / Not met;
--    Met and N/A need none). On 2026-12-18 113 of 120 active maintenance items already had it; this moves the other 7
--    (P21B, P39, HW02, KD01, P22 from 'required'; P14, P19 from 'optional'). walkthrough_submit and the screen already read this
--    column (the walkthrough photo rule in CLAUDE.md), so no function changes for it.
--
-- 2. The pause / stop / over-time reason "Staff shortage" reads "Caregiver shortage". Only the words change: the stored code
--    stays 'staff_shortage' (CHECKs, old rows and the reason functions are untouched). The two reports that print the words
--    (overseer_accountability_report, overseer_my_reports) are redefined from their live text with that one string swapped;
--    the block refuses to run unless the string appears exactly once in each, and CREATE OR REPLACE keeps owner, grants and
--    search_path.

update public.walkthrough_item
   set photo_requirement = 'required_if_problem', updated_at = now()
 where active
   and category = 'maintenance'
   and photo_requirement is distinct from 'required_if_problem';

do $$
declare
  f record;
  def text;
  hits int;
begin
  for f in
    select p.oid, p.proname
      from pg_proc p join pg_namespace n on n.oid = p.pronamespace
     where n.nspname = 'public' and p.proname in ('overseer_accountability_report', 'overseer_my_reports')
  loop
    def := pg_get_functiondef(f.oid);
    hits := (select count(*) from regexp_matches(def, 'Staff shortage', 'g'));
    if hits = 0 and position('Caregiver shortage' in def) > 0 then
      continue; -- already changed
    end if;
    if hits <> 1 then
      raise exception '% has % copies of the label, expected 1', f.proname, hits;
    end if;
    execute replace(def, 'Staff shortage', 'Caregiver shortage');
  end loop;
end $$;
