-- A shared training pair: a walkthrough the other person already SUBMITTED this week shows as submitted on both Today pages.
-- Before this, overseer_today and overseer_tuesday_ranking looked only at the viewer's own walkthroughs, so a home the partner had finished
-- still said "Start this week's walkthrough" and could be done twice. Display only: no form, task, duty, table, policy or grant changes.
-- Who is affected: only a pair with overseer_cover.shared_work on, at that pair's homes, while the window runs (overseer_pair_ok()). For
-- everybody else overseer_pair_ok() is false and both answers are what they were.
--   overseer_today            own walkthrough first; the partner's submitted one when she has none, or only an empty draft.
--   overseer_tuesday_ranking  counts the partner's submitted walkthrough for the home (the newest submitted one is used).
-- Both are changed IN PLACE (read the live definition, replace one expression, refuse unless it occurs exactly once); owner, grants and
-- search_path are kept. Safe to apply twice.
set local lock_timeout = '3s';

do $mig$
declare
  d text; r record;
begin
  for r in select * from (values
    ('public.overseer_today(uuid)',
     '(v_lead or w.overseer_id = auth.uid()) order by w.created_at desc limit 1',
     '(v_lead or w.overseer_id = auth.uid() or (w.status = ''submitted'' and not w.is_practice and public.overseer_pair_ok(w.overseer_id, w.facility_id)))'
     || ' order by case when v_lead then 0 when w.overseer_id <> auth.uid() then 1'
     || ' when w.status = ''draft'' and not exists (select 1 from public.walkthrough_answer a0 where a0.walkthrough_id = w.id) then 2 else 0 end, w.created_at desc limit 1'),
    ('public.overseer_tuesday_ranking()',
     'where w.overseer_id = v_uid and not w.is_practice and w.status = ''submitted''',
     'where (w.overseer_id = v_uid or public.overseer_pair_ok(w.overseer_id, w.facility_id)) and not w.is_practice and w.status = ''submitted''')
  ) x(fn, v_old, v_new) loop
    d := pg_get_functiondef(r.fn::regprocedure);
    if position(r.v_new in d) > 0 then continue; end if;
    if (length(d) - length(replace(d, r.v_old, ''))) / length(r.v_old) <> 1 then
      raise exception '%: expected exactly one "%"; nothing changed', r.fn, r.v_old;
    end if;
    execute replace(d, r.v_old, r.v_new);
  end loop;
end $mig$;

revoke all on function public.overseer_today(uuid) from public, anon;
revoke all on function public.overseer_tuesday_ranking() from public, anon;
