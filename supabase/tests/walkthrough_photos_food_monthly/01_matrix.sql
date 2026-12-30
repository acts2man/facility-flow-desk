-- The photo-rule matrix, with the fourth setting 'always' (copied from walkthrough_photo_rule/01_matrix.sql). Run ONCE on a database WITHOUT the migration ("before") and once WITH it ("after"); the runner
-- compares the two. Every case is a fresh walkthrough in its own week (the one-per-home-week index), one answer, and a
-- real public.walkthrough_submit() call as the overseer. Prints one line per case:
--
--   CASE|<photo_requirement>|<status>|<photo|nophoto>|<ALLOWED|BLOCKED>|<error or ->
--
-- A database whose CHECK still has only the two original values simply skips the 'required_if_problem' rows, so the
-- "before" run prints 16 lines and the "after" run prints 24. Nothing persists: the caller wraps this in a rollback.
begin;
set client_min_messages = warning;
select set_config('request.jwt.claim.sub', 'a0000000-0000-4000-8000-000000000001', false);

do $m$
declare
  v_fac   uuid := 'a0000000-0000-4000-8000-0000000000f1';
  v_ov    uuid := 'a0000000-0000-4000-8000-000000000001';
  v_third boolean;
  v_always boolean;
  rec     record;
  v_item  uuid;
  v_w     uuid;
  v_res   jsonb;
  v_date  date;
  i       integer := 0;
begin
  -- does this database allow the third value at all?
  select pg_get_constraintdef(oid) like '%required_if_problem%' into v_third
    from pg_constraint where conname = 'walkthrough_item_photo_requirement_check';
  select pg_get_constraintdef(oid) like '%always%' into v_always
    from pg_constraint where conname = 'walkthrough_item_photo_requirement_check';
  -- The per-setting matrix measures ONE answer per walkthrough, so the two home-wide 'always' items (front / back) are switched
  -- off inside this rolled-back transaction; the item-must-be-answered rule has its own checks in 02_behaviour.sql.
  update public.walkthrough_item set active = false where code in ('EF00', 'RX00');

  create temp table pr_case (seq integer, req text, status text, photo text, verdict text, err text) on commit drop;

  for rec in
    select r.req, s.status, p.has_photo
      from (values ('optional', 1), ('required', 2), ('required_if_problem', 3), ('always', 4)) r(req, ord)
      cross join (values ('met', 1), ('needs_attention', 2), ('not_met', 3), ('na', 4)) s(status, ord)
      cross join (values (false), (true)) p(has_photo)
     order by r.ord, s.ord, p.has_photo
  loop
    if rec.req = 'required_if_problem' and not v_third then continue; end if;
    if rec.req = 'always' and not v_always then continue; end if;
    i := i + 1;

    -- one item per setting, category 'safety' so the maintenance-route refusal cannot mask the photo one
    insert into public.walkthrough_item (code, section, section_label, sort, label, category, ask_urgent, photo_requirement, bucket)
    values ('ZP_' || rec.req, 'physical_plant', 'Physical plant', 900, 'Matrix item (' || rec.req || ')', 'safety', false, rec.req, 'other')
    on conflict (code) do update set photo_requirement = excluded.photo_requirement
    returning id into v_item;

    v_date := date '2026-01-05' + (i * 7);   -- a Monday of its own for every case
    insert into public.walkthrough (facility_id, overseer_id, client_key, walkthrough_date, week_start, status, arrival_at, departure_at)
    values (v_fac, v_ov, gen_random_uuid(), v_date, public.overseer__week_start(v_date), 'draft',
            v_date + time '09:00', v_date + time '10:00')
    returning id into v_w;

    insert into public.walkthrough_answer (walkthrough_id, item_id, status, photo_paths)
    values (v_w, v_item, rec.status,
            case when rec.has_photo then array[v_w::text || '/aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee.jpg'] else '{}'::text[] end);

    v_res := public.walkthrough_submit(v_w);

    insert into pr_case values (i, rec.req, rec.status, case when rec.has_photo then 'photo' else 'nophoto' end,
      case when coalesce((v_res ->> 'ok')::boolean, false) then 'ALLOWED' else 'BLOCKED' end,
      coalesce(v_res ->> 'error', '-'));
  end loop;

  create temp table pr_out (line text) on commit drop;
  insert into pr_out
    select 'CASE|' || req || '|' || status || '|' || photo || '|' || verdict || '|' || err from pr_case order by seq;
  insert into pr_out select 'COUNT|' || count(*)::text from pr_case;
end $m$;

select line from pr_out;
rollback;
