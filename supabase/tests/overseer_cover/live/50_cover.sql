-- part 6: cover set through the real RPC as a real executive, probes, refusals, end
do $c$
#variable_conflict use_column
declare ex uuid; a uuid; b uuid; tl uuid; hd uuid; v text; id1 text; id2 text; id3 text; t date := public.overseer__today(); r record; ra bigint; rb bigint;
begin
  select uid into ex from pg_temp.seats where label='exec'; select uid into a from pg_temp.seats where label='A'; select uid into b from pg_temp.seats where label='B';
  select uid into tl from pg_temp.seats where label='TL'; select uid into hd from pg_temp.seats where label='HD';

  -- refusals: every seat that is not an executive is refused (42501), on a dry run too
  for r in select label, uid from pg_temp.seats where label <> 'exec' loop
    v := pg_temp.pr(r.uid, format('select public.overseer_cover_set(%L,%L,%L,%L,null,true)::text', a, b, t, t + 3));
    perform pg_temp.ck('set cover refused for ' || r.label, v = 'ERR:42501', v);
  end loop;
  v := pg_temp.pr(ex, format('select public.overseer_cover_set(%L,%L,%L,%L,null,true)::text', a, b, t, t + 30));
  perform pg_temp.ck('a 31-day window is refused', v like '%"ok": false%' or v like '%"ok":false%', v);
  v := pg_temp.pr(ex, format('select public.overseer_cover_set(%L,%L,%L,null,null,true)::text', a, b, t));
  perform pg_temp.ck('no end date is refused', v like '%false%', v);
  v := pg_temp.pr(ex, format('select public.overseer_cover_set(%L,%L,%L,%L,null,true)::text', a, b, t - 1, t + 3));
  perform pg_temp.ck('a window starting in the past is refused', v like '%false%', v);
  v := pg_temp.pr(ex, format('select public.overseer_cover_set(%L,%L,%L,%L,null,true)::text', a, a, t, t + 3));
  perform pg_temp.ck('covering herself is refused', v like '%false%', v);
  v := pg_temp.pr(ex, format('select public.overseer_cover_set(%L,%L,%L,%L,null,true)::text', tl, b, t, t + 3));
  perform pg_temp.ck('covering a person who is not an overseer is refused', v like '%false%', v);
  perform pg_temp.ck('dry runs wrote nothing (overseer_cover empty)', (select count(*) from public.overseer_cover) = 0);

  -- A is out; B covers (real run, as the executive)
  v := pg_temp.pr(ex, format('select public.overseer_cover_set(%L,%L,%L,%L,%L,false)::text', a, b, t, t + 6, 'rolled-back proof'));
  perform pg_temp.ck('executive sets cover A -> B (7 days)', v like '%true%' and v not like 'ERR:%', v);
  perform pg_temp.ck('exactly one overseer_cover row and one linked user_coverage row', (select count(*) from public.overseer_cover) = 1 and (select count(*) from public.overseer_cover c join public.user_coverage u on u.id = c.user_coverage_id) = 1);
  v := pg_temp.pr(ex, format('select public.overseer_cover_set(%L,%L,%L,%L,null,true)::text', a, b, t + 2, t + 4));
  perform pg_temp.ck('an overlapping window for the same pair is refused', v like '%false%', v);
  perform pg_temp.run_probes('coverB'); perform pg_temp.run_gen('coverB');

  -- other seats unchanged (A, C, TL, HD, exec, ... ) except B
  v := pg_temp.diffs('coverB', 'B');
  perform pg_temp.ck('cover A -> B: no seat other than B changes in any probe', v = '', v);
  perform pg_temp.ck('cover A -> B: the four task makers (dry run) give identical output (no task doubles)', not exists (select 1 from pg_temp.pr_t s join pg_temp.pr_t b2 on b2.stage='before' and b2.seat=s.seat and b2.k=s.k where s.stage='coverB' and s.seat='GEN' and s.v is distinct from b2.v));
  -- B now sees A's homes, exactly
  perform pg_temp.ck('B resident rows = B before + A before', pg_temp.pv('coverB','B','resident_rows')::bigint = pg_temp.pv('before','B','resident_rows')::bigint + pg_temp.pv('before','A','resident_rows')::bigint, pg_temp.pv('before','B','resident_rows') || '+' || pg_temp.pv('before','A','resident_rows') || ' -> ' || pg_temp.pv('coverB','B','resident_rows'));
  perform pg_temp.ck('B schedule homes = A homes + B homes', pg_temp.pv('coverB','B','sched_homes') = (select string_agg(x, ',' order by x) from (select unnest(string_to_array(pg_temp.pv('before','A','sched_homes') || ',' || pg_temp.pv('before','B','sched_homes'), ',')) x) z), pg_temp.pv('coverB','B','sched_homes'));
  perform pg_temp.ck('B can now open the walkthrough list of A''s home', pg_temp.pv('before','B','wlist_A') is distinct from 'true' and pg_temp.pv('coverB','B','wlist_A') = pg_temp.pv('before','A','wlist_A'), pg_temp.pv('before','B','wlist_A') || ' -> ' || pg_temp.pv('coverB','B','wlist_A'));
  perform pg_temp.ck('B sees A''s home in overseer_today(home)', pg_temp.pv('coverB','B','today_A') = pg_temp.pv('before','A','today_A'), pg_temp.pv('before','B','today_A') || ' -> ' || pg_temp.pv('coverB','B','today_A'));
  perform pg_temp.ck('B medication rows for A''s resident = what A sees', pg_temp.pv('coverB','B','medication_A') = pg_temp.pv('before','A','medication_A'), pg_temp.pv('before','B','medication_A') || ' -> ' || pg_temp.pv('coverB','B','medication_A') || ' (A ' || pg_temp.pv('before','A','medication_A') || ')');
  perform pg_temp.ck('B medication write on A''s resident = what A can do', pg_temp.pv('coverB','B','med_ins_A') = pg_temp.pv('before','A','med_ins_A'), pg_temp.pv('before','B','med_ins_A') || ' -> ' || pg_temp.pv('coverB','B','med_ins_A') || ' (A ' || pg_temp.pv('before','A','med_ins_A') || ')');
  perform pg_temp.ck('B medication delete stays what it was (no new delete right)', pg_temp.pv('coverB','B','med_del_A') = pg_temp.pv('before','B','med_del_A'), pg_temp.pv('before','B','med_del_A') || ' -> ' || pg_temp.pv('coverB','B','med_del_A'));
  perform pg_temp.ck('B level unchanged', pg_temp.pv('coverB','B','level') = pg_temp.pv('before','B','level'));
  perform pg_temp.ck('money stays locked for B (invoice rows unchanged)', pg_temp.pv('coverB','B','invoice_rows') = pg_temp.pv('before','B','invoice_rows'), pg_temp.pv('before','B','invoice_rows') || ' -> ' || pg_temp.pv('coverB','B','invoice_rows'));
  perform pg_temp.ck('B''s own home is still reachable', pg_temp.pv('coverB','B','wlist_B') = pg_temp.pv('before','B','wlist_B'));
  -- a third overseer C (if present) learns nothing of A
  if exists (select 1 from pg_temp.seats where label='C') then
    perform pg_temp.ck('C cannot open A''s home', pg_temp.pv('coverB','C','wlist_A') = pg_temp.pv('before','C','wlist_A'));
  end if;

  -- cover for the other tiers: A also covered by the Team Lead and the Home Director (tasks only: homes and medication stay as they were)
  v := pg_temp.pr(ex, format('select public.overseer_cover_set(%L,%L,%L,%L,null,false)::text', a, tl, t, t + 6));
  perform pg_temp.ck('executive sets cover A -> Team Lead', v like '%true%' and v not like 'ERR:%', v);
  v := pg_temp.pr(ex, format('select public.overseer_cover_set(%L,%L,%L,%L,null,false)::text', a, hd, t, t + 6));
  perform pg_temp.ck('executive sets cover A -> Home Director', v like '%true%' and v not like 'ERR:%', v);
  perform pg_temp.run_probes('coverAll'); perform pg_temp.run_gen('coverAll');
  for r in select seat, k, v from pg_temp.pr_t s where stage='coverAll' and seat in ('TL','HD') and v is distinct from (select b2.v from pg_temp.pr_t b2 where b2.stage='before' and b2.seat=s.seat and b2.k=s.k) loop
    perform pg_temp.ck('Team Lead / Home Director cover changes only the task view (' || r.seat || '.' || r.k || ')', r.k = 'tasks_of_A', r.seat || '.' || r.k);
  end loop;
  v := pg_temp.diffs('coverAll', 'B');
  perform pg_temp.ck('all three covers: no other seat changes beyond the Team Lead / Home Director task view', not exists (select 1 from pg_temp.pr_t s join pg_temp.pr_t b2 on b2.stage='before' and b2.seat=s.seat and b2.k=s.k
      where s.stage='coverAll' and s.seat not in ('B') and s.v is distinct from b2.v and not (s.seat in ('TL','HD') and s.k = 'tasks_of_A')), v);
  perform pg_temp.ck('all three covers: task makers still identical', not exists (select 1 from pg_temp.pr_t s join pg_temp.pr_t b2 on b2.stage='before' and b2.seat=s.seat and b2.k=s.k where s.stage='coverAll' and s.seat='GEN' and s.v is distinct from b2.v));
  perform pg_temp.say('task view of A (tasks_of_A): TL ' || pg_temp.pv('before','TL','tasks_of_A') || ' -> ' || pg_temp.pv('coverAll','TL','tasks_of_A') || ', HD ' || pg_temp.pv('before','HD','tasks_of_A') || ' -> ' || pg_temp.pv('coverAll','HD','tasks_of_A') || ', B ' || pg_temp.pv('before','B','tasks_of_A') || ' -> ' || pg_temp.pv('coverB','B','tasks_of_A') || ' (HD sees all tasks already)');

  -- end all three as the executive; everything must return to the baseline
  for r in select id from public.overseer_cover where cancelled_at is null loop
    v := pg_temp.pr(ex, format('select public.overseer_cover_end(%L,false)::text', r.id));
    perform pg_temp.ck('executive ends cover ' || left(r.id::text, 8), v like '%true%' and v not like 'ERR:%', v);
  end loop;
  v := pg_temp.pr(b, format('select public.overseer_cover_end(%L,false)::text', (select id from public.overseer_cover limit 1)));
  perform pg_temp.ck('the covering overseer cannot end cover herself', v = 'ERR:42501', v);
  perform pg_temp.run_probes('ended'); perform pg_temp.run_gen('ended');
  v := pg_temp.diffs('ended');
  perform pg_temp.ck('after the executive ends cover: every probe for every seat equals the baseline', v = '', v);
  perform pg_temp.ck('B can no longer open A''s home after the end', pg_temp.pv('ended','B','wlist_A') = pg_temp.pv('before','B','wlist_A'));
  v := pg_temp.pr(ex, format('select public.overseer_cover_end(%L,false)::text', (select id from public.overseer_cover limit 1)));
  perform pg_temp.ck('ending an already-ended cover is refused', v like '%false%', v);
  -- dates: a window that starts tomorrow gives nothing today
  v := pg_temp.pr(ex, format('select public.overseer_cover_set(%L,%L,%L,%L,null,false)::text', a, b, t + 1, t + 3));
  perform pg_temp.ck('a window that starts tomorrow is accepted', v like '%true%' and v not like 'ERR:%', v);
  perform pg_temp.run_probes('future', 'B');
  perform pg_temp.ck('a window that starts tomorrow gives B nothing today', not exists (select 1 from pg_temp.pr_t s join pg_temp.pr_t b2 on b2.stage='before' and b2.seat='B' and b2.k=s.k where s.stage='future' and s.seat='B' and s.k in ('resident_rows','wlist_A','sched_homes','medication_A','today_A') and s.v is distinct from b2.v));
  -- a window that has run out: push the stored dates into the past directly (owner role, rolled back) and look again
  update public.overseer_cover set starts_on = t - 5, ends_on = t - 1 where cancelled_at is null;
  perform pg_temp.run_probes('expired', 'B');
  perform pg_temp.ck('a window that ended yesterday gives B nothing', not exists (select 1 from pg_temp.pr_t s join pg_temp.pr_t b2 on b2.stage='before' and b2.seat='B' and b2.k=s.k where s.stage='expired' and s.seat='B' and s.k in ('resident_rows','wlist_A','sched_homes','medication_A','today_A') and s.v is distinct from b2.v));
  update public.overseer_cover set starts_on = t, ends_on = t where cancelled_at is null;
  perform pg_temp.run_probes('lastday', 'B');
  perform pg_temp.ck('a window that ends today still works today (last day included)', pg_temp.pv('lastday','B','wlist_A') = pg_temp.pv('before','A','wlist_A') and pg_temp.pv('lastday','B','resident_rows')::bigint = pg_temp.pv('before','B','resident_rows')::bigint + pg_temp.pv('before','A','resident_rows')::bigint);
  -- the covered overseer loses her role row: nothing
  delete from public.functional_assignment where lower(user_email) = (select lower(email) from public.user_profile where id = a) and public.normalize_role(assigned_role) = 'home_overseer';
  perform pg_temp.run_probes('norole', 'B');
  perform pg_temp.ck('if the covered person no longer holds the overseer role, the cover gives nothing', pg_temp.pv('norole','B','resident_rows') = pg_temp.pv('before','B','resident_rows'), pg_temp.pv('norole','B','resident_rows'));
end $c$;
