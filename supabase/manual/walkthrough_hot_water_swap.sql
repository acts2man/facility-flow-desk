-- SWAP statement: replaces the single hot-water item (P21) with the kitchen item (P21K) and the per-bathroom item (P21B).
-- Run by hand (owner). One transaction: it either does all three changes or none.
--
-- It REFUSES when a walkthrough that is still a draft holds an answer to P21 (the server rejects a whole save that names an inactive
-- item, so turning P21 off under a draft would strand that draft: that save returns the error, and any answer listed BEFORE the bad one in the same save is kept). Run it when no draft holds a P21 answer, or after those walkthroughs
-- are submitted or cancelled. Submitted answers to P21 are never touched: the old rows keep pointing at P21, which only becomes inactive.
-- Phone-only drafts (answers that never reached the server) cannot be seen from here; the screen keeps them but no longer sends an answer
-- for an item that is not on the list, so they cannot block a save.
do $swap$
declare n_draft integer; n_new integer; n_on integer; n_off integer;
begin
  select count(*) into n_new from public.walkthrough_item where code in ('P21K', 'P21B') and not active;
  if n_new <> 2 then
    raise exception 'hot water swap: P21K and P21B must both exist and be inactive (found % such rows). Nothing changed.', n_new;
  end if;
  if not exists (select 1 from public.walkthrough_item where code = 'P21' and active) then
    raise exception 'hot water swap: P21 is not active. Nothing changed.';
  end if;
  select count(*) into n_draft
    from public.walkthrough_answer a join public.walkthrough_item i on i.id = a.item_id join public.walkthrough w on w.id = a.walkthrough_id
   where i.code = 'P21' and w.status = 'draft';
  if n_draft > 0 then
    raise exception 'hot water swap refused: % draft walkthrough answer(s) still use P21. Let those walkthroughs be submitted or cancelled first. Nothing changed.', n_draft;
  end if;
  update public.walkthrough_item set active = true, updated_at = now() where code in ('P21K', 'P21B');
  get diagnostics n_on = row_count;
  update public.walkthrough_item set active = false, updated_at = now() where code = 'P21';
  get diagnostics n_off = row_count;
  if n_on <> 2 or n_off <> 1 then
    raise exception 'hot water swap: expected 2 turned on and 1 turned off, got % and % - nothing was changed', n_on, n_off;
  end if;
end $swap$;
-- To undo: set P21 active = true and P21K, P21B active = false (same table, same three rows).
