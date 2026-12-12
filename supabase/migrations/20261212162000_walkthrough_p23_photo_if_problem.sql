-- P23 (Fridge / freezer: contaminated or spoiled food thrown out, all open items dated and rotated) now needs a photo only when the
-- answer is Needs attention or Not met. Owner decision (Troy, 2026-12-12). ONE row changes; every other photo rule is left exactly as it is.
-- Rollback: supabase/rollbacks/20261212162000_rollback_walkthrough_p23_photo_if_problem.sql.
--
-- Nothing else is touched: no other item, no function, no answer. walkthrough_submit already treats 'required_if_problem' correctly
-- (needs a photo only on Needs attention / Not met; Met and N/A are exempt), so no server code changes here.

do $$
declare v_n int; v_before text;
begin
  select photo_requirement into v_before from public.walkthrough_item where code = 'P23';
  if v_before is null then raise exception 'P23 not found'; end if;
  if v_before not in ('optional', 'required_if_problem') then
    raise exception 'P23 is % today, not optional; stopping so a different owner choice is not overwritten', v_before;
  end if;

  update public.walkthrough_item set photo_requirement = 'required_if_problem' where code = 'P23';
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'expected to change exactly 1 row (P23), changed %', v_n; end if;

  if (select photo_requirement from public.walkthrough_item where code = 'P23') <> 'required_if_problem' then
    raise exception 'P23 does not read required_if_problem after the update';
  end if;
end $$;
