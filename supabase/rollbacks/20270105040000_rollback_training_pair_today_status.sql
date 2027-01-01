-- Rollback of 20270105040000_training_pair_today_status.sql: both functions count only the viewer's own walkthroughs again.
set local lock_timeout = '3s';

do $rb$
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
    if position(r.v_new in d) = 0 then continue; end if;
    if (length(d) - length(replace(d, r.v_new, ''))) / length(r.v_new) <> 1 then
      raise exception '%: expected exactly one "%"; nothing changed', r.fn, r.v_new;
    end if;
    execute replace(d, r.v_new, r.v_old);
  end loop;
end $rb$;

revoke all on function public.overseer_today(uuid) from public, anon;
revoke all on function public.overseer_tuesday_ranking() from public, anon;
