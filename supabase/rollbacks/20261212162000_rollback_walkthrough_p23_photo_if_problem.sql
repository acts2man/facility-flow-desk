-- Rollback of 20261212162000_walkthrough_p23_photo_if_problem.sql: P23 goes back to optional. One row; nothing else changes.
do $$
declare v_n int;
begin
  update public.walkthrough_item set photo_requirement = 'optional' where code = 'P23';
  get diagnostics v_n = row_count;
  if v_n <> 1 then raise exception 'expected to change exactly 1 row (P23), changed %', v_n; end if;
end $$;
