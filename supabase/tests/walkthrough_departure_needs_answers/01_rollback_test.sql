-- Rolled-back proof for 20261215041000_walkthrough_departure_needs_answers.sql.
-- Run as ONE batch: the migration text first, then this block (see assemble.sh). It always ends in
-- RAISE EXCEPTION, so nothing persists. It resets two existing walkthroughs to "arrived, no departure"
-- INSIDE the transaction only (session_replication_role = replica to get past the frozen trigger).
--
-- Cases:
--   A. 0 answers  : walkthrough_stamp_departure and visit_skip_departure both refuse (code no_answers,
--                   "Answer at least one item first."), and departure_at stays null.
--   B. 1 answer   : save one answer, then departure is recorded; a second call is an idempotent retry.
--   C. 54 answers : a normal visit (Home 13, 54 answers) records its departure exactly as before, answers untouched.
--   D. walkthrough_get shows entered_after_checkout only for answers created after the departure.
do $$
declare
  dw uuid := '91c7d133-f1a9-4186-bde8-e535f442e744';          -- Diana, Home 21 (0 answers on live)
  du uuid := 'bfbe687a-fc4e-4089-a85c-ed788e33f0f2';
  dphoto text;
  hw uuid; hu uuid; hphoto text;
  item uuid;
  r jsonb; out text := ''; n0 int; n1 int; dep timestamptz; vdep timestamptz; vover boolean; vmin numeric;
  fails int := 0;
begin
  select departure_photo_path into dphoto from public.walkthrough where id = dw;
  select w.id, w.overseer_id, w.departure_photo_path into hw, hu, hphoto
    from public.walkthrough_visit v join public.walkthrough w on w.id = v.walkthrough_id
   where v.id = '08e10a3c-25bc-45e1-aae3-0f1f46ebc99c';
  select id into item from public.walkthrough_item where code = 'P01' and active;

  -- reset both to "arrived, not departed" (this transaction only)
  set local session_replication_role = replica;
  update public.walkthrough_visit set departure_at = null, over = null, actual_minutes = null, elapsed_microseconds = null,
         departure_photo_path = null where walkthrough_id in (dw, hw);
  update public.walkthrough set departure_at = null, departure_photo_path = null, status = 'draft' where id in (dw, hw);
  -- Diana's real arrival was hours ago, so a departure stamped "now" would be over time and need a reason (the
  -- existing rule). Put HER arrival 10 minutes ago so cases A and B test the new guard, not the over-time rule.
  update public.walkthrough_visit set arrival_at = now() - interval '10 minutes' where walkthrough_id = dw;
  update public.walkthrough set arrival_at = now() - interval '10 minutes' where id = dw;
  set local session_replication_role = origin;

  select count(*) into n0 from public.walkthrough_answer where walkthrough_id = dw;
  out := out || format('BEFORE A: answers=%s departure=%s', n0, (select departure_at from public.walkthrough where id = dw)) || E'\n';

  -- A: 0 answers
  perform set_config('request.jwt.claims', json_build_object('sub', du, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', du::text, true);
  r := public.walkthrough_stamp_departure(dw, dphoto);
  out := out || 'A1 stamp, 0 answers -> ' || r::text || E'\n';
  if (r->>'ok')::boolean is not false or r->>'code' <> 'no_answers' or r->>'error' <> 'Answer at least one item first.' then fails := fails + 1; end if;
  r := public.visit_skip_departure(dw, 'The departure photo would not upload.');
  out := out || 'A2 skip,  0 answers -> ' || r::text || E'\n';
  if (r->>'ok')::boolean is not false or r->>'code' <> 'no_answers' then fails := fails + 1; end if;
  select departure_at into dep from public.walkthrough where id = dw;
  out := out || 'A3 departure_at after refusals = ' || coalesce(dep::text, 'NULL') || E'\n';
  if dep is not null then fails := fails + 1; end if;

  -- B: 1 answer
  r := public.walkthrough_save_answers(dw, jsonb_build_array(jsonb_build_object('item_id', item, 'status', 'met')));
  out := out || 'B1 save 1 answer -> ' || r::text || E'\n';
  r := public.walkthrough_stamp_departure(dw, dphoto);
  out := out || 'B2 stamp, 1 answer  -> ' || r::text || E'\n';
  if (r->>'ok')::boolean is not true then fails := fails + 1; end if;
  select w.departure_at, v.departure_at, v.over, v.actual_minutes into dep, vdep, vover, vmin
    from public.walkthrough w join public.walkthrough_visit v on v.walkthrough_id = w.id where w.id = dw;
  out := out || format('B3 walkthrough.departure_at=%s visit.departure_at=%s over=%s minutes=%s', dep, vdep, vover, round(vmin, 1)) || E'\n';
  if dep is null or vdep is null then fails := fails + 1; end if;
  r := public.walkthrough_stamp_departure(dw, dphoto);
  out := out || 'B4 retry            -> ' || r::text || E'\n';
  if (r->>'ok')::boolean is not true then fails := fails + 1; end if;

  -- C: normal 54-answer visit
  perform set_config('request.jwt.claims', json_build_object('sub', hu, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', hu::text, true);
  select count(*) into n0 from public.walkthrough_answer where walkthrough_id = hw;
  r := public.walkthrough_stamp_departure(hw, hphoto);
  select count(*) into n1 from public.walkthrough_answer where walkthrough_id = hw;
  select v.over, v.actual_minutes into vover, vmin from public.walkthrough_visit v where v.walkthrough_id = hw;
  out := out || format('C  stamp, %s answers -> %s ; answers after=%s over=%s minutes=%s', n0, r::text, n1, vover, round(vmin, 1)) || E'\n';
  if n0 <> 54 or n1 <> 54 or (r->>'ok')::boolean is not true or vmin is null then fails := fails + 1; end if;

  -- D: derived marker (answer created after departure)
  perform set_config('request.jwt.claims', json_build_object('sub', du, 'role', 'authenticated')::text, true);
  perform set_config('request.jwt.claim.sub', du::text, true);
  r := public.walkthrough_get(dw);
  out := out || 'D1 get (answer saved before departure) -> entered_after_checkout=' || coalesce((r->'entered_after_checkout')::text, 'null') || E'\n';
  if jsonb_typeof(r->'entered_after_checkout') <> 'null' then fails := fails + 1; end if;
  perform public.walkthrough_save_answers(dw, jsonb_build_array(jsonb_build_object('item_id', (select id from public.walkthrough_item where code = 'P02' and active), 'status', 'na')));
  -- inside one transaction now() never moves, so place that answer one minute after the departure
  update public.walkthrough_answer set created_at = dep + interval '1 minute' where walkthrough_id = dw and item_id = (select id from public.walkthrough_item where code = 'P02' and active);
  r := public.walkthrough_get(dw);
  out := out || 'D2 get (one answer saved after departure) -> entered_after_checkout=' || coalesce((r->'entered_after_checkout')::text, 'null') || E'\n';
  if coalesce((r->'entered_after_checkout'->>'count')::int, 0) <> 1 then fails := fails + 1; end if;

  raise exception E'PLANNED ROLLBACK. failed_checks=%\n%', fails, out;
end $$;
