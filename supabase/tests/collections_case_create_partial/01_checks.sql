-- Rolled-back proof for 20261216001500. Run assemble.sh and paste the output into one
-- execute_sql call: the migration runs first, then these checks, then RAISE EXCEPTION
-- so nothing is kept. Every result is in the final exception message.
do $$
declare
  v_res uuid; v_case uuid; v_case2 uuid; v_partial uuid; v_full uuid; v_out jsonb;
  r record; v_log text := ''; v_fail int := 0; v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_open_before int; v_open_after int;
begin
  select count(*) into v_open_before from collection_case where status <> 'closed';

  -- A. stale closed_at repaired
  if (select count(*) from collection_case where status<>'closed' and closed_at is not null) = 0
    then v_log := v_log||'PASS A no open case has closed_at; ';
    else v_fail := v_fail+1; v_log := v_log||'FAIL A stale closed_at remain; '; end if;

  -- B. ensure_collection_case creates a case for a resident with none (crashed before)
  select r2.id into v_res from resident r2
   where exists(select 1 from accounting_invoice ai where ai.resident_id=r2.id and ai.status not in ('paid','void') and ai.balance>0 and coalesce(ai.is_soft_deleted,false)=false)
     and not exists(select 1 from collection_case c where c.resident_id=r2.id and c.status<>'closed' and coalesce(c.llc_id,'')=coalesce(r2.llc_id,''))
   limit 1;
  v_case := public.ensure_collection_case(v_res, (select llc_id from resident where id=v_res));
  v_case2 := public.ensure_collection_case(v_res, (select llc_id from resident where id=v_res));
  if v_case is not null and v_case = v_case2
    then v_log := v_log||'PASS B created '||left(v_case::text,8)||' payer='||coalesce(left((select payer_alias_id::text from collection_case where id=v_case),8),'null')||', second call reused it; ';
    else v_fail := v_fail+1; v_log := v_log||'FAIL B; '; end if;

  -- C. partial payment: a case with overdue money stays open, cadence continues
  select c.id into v_partial from collection_case c
   where c.status<>'closed' and public.collections_case_overdue_balance(c.id) > 0 limit 1;
  v_out := public.log_collection_effort(v_partial,'phone','payment_received',50,null,null,null,'proof',null,'proof partial',v_today,false);
  select status, closed_at, next_follow_up_date into r from collection_case where id=v_partial;
  if r.status <> 'closed' and r.closed_at is null and r.next_follow_up_date = v_today + 3
    then v_log := v_log||'PASS C partial stays '||r.status||', next '||r.next_follow_up_date||'; ';
    else v_fail := v_fail+1; v_log := v_log||'FAIL C status='||r.status||' closed_at='||coalesce(r.closed_at::text,'null')||' next='||coalesce(r.next_follow_up_date::text,'null')||'; '; end if;

  -- D. full payment: nothing overdue left -> case closes and STAYS closed
  select c.id into v_full from collection_case c
   where c.status<>'closed' and public.collections_case_overdue_balance(c.id) = 0 limit 1;
  v_out := public.log_collection_effort(v_full,'phone','payment_received',50,null,null,null,'proof',null,'proof full',v_today,false);
  select status, closed_at into r from collection_case where id=v_full;
  if r.status = 'closed' and r.closed_at is not null and v_out->>'new_status' = 'closed'
    then v_log := v_log||'PASS D full closes and stays closed; ';
    else v_fail := v_fail+1; v_log := v_log||'FAIL D status='||r.status||' ret='||coalesce(v_out->>'new_status','?')||'; '; end if;

  -- E. no new "closed but open" rows were made
  if (select count(*) from collection_case where status<>'closed' and closed_at is not null) = 0
    then v_log := v_log||'PASS E no stuck cases after logging; ';
    else v_fail := v_fail+1; v_log := v_log||'FAIL E; '; end if;

  -- F. a normal outcome still behaves as before
  v_out := public.log_collection_effort(v_partial,'phone','no_answer',null,null,null,null,'proof',null,'proof',v_today,false);
  if (select next_follow_up_date from collection_case where id=v_partial) = v_today + 3
    then v_log := v_log||'PASS F no_answer still +3 days; ';
    else v_fail := v_fail+1; v_log := v_log||'FAIL F; '; end if;

  -- G. grants
  if not has_function_privilege('anon','public.ensure_collection_case(uuid,text)','execute')
     and not has_function_privilege('anon','public.log_collection_effort(uuid,text,text,numeric,numeric,date,text,text,uuid,text,date,boolean)','execute')
     and has_function_privilege('authenticated','public.ensure_collection_case(uuid,text)','execute')
    then v_log := v_log||'PASS G anon revoked, authenticated kept; ';
    else v_fail := v_fail+1; v_log := v_log||'FAIL G grants; '; end if;

  select count(*) into v_open_after from collection_case where status <> 'closed';
  raise exception 'PROOF (rolled back) fail=% open_before=% open_after=% :: %', v_fail, v_open_before, v_open_after, v_log;
end $$;
