-- Rolled-back proof for 20261217041500. assemble.sh output goes into one execute_sql call; the
-- migration runs, then these checks, then RAISE EXCEPTION so nothing is kept.
do $$
declare
  v_case uuid; v_inv record; v_pay uuid; v_n int; v_out jsonb; r record; v_today date := (now() at time zone 'America/Los_Angeles')::date;
  v_log text := ''; v_fail int := 0; v_mc uuid; v_cnt_before int;
begin
  -- pick an open non-MasterCare case with an open invoice
  select c.id, ai.id inv, ai.resident_id, ai.payer_alias_id, ai.llc_id into v_inv
    from collection_case c join accounting_invoice ai on ai.resident_id=c.resident_id and ai.payer_alias_id=c.payer_alias_id
    join payer_alias pa on pa.id=c.payer_alias_id
   where c.status<>'closed' and ai.balance>5 and ai.status not in ('paid','void') and coalesce(ai.is_soft_deleted,false)=false
     and coalesce(pa.collections_track,'')<>'mastercare' and pa.canonical not ilike '%mastercare%'
     and not exists (select 1 from collection_effort e where e.collection_case_id=c.id and e.created_at>now()-interval '2 days')
   limit 1;
  v_case := v_inv.id; -- first column of the select is the case id
  -- v_inv.id is the case id (first column)
  insert into collection_effort (collection_case_id,resident_id,llc_id,payer_alias_id,contact_date,contact_method,outcome,amount_collected,performed_by,notes)
  values (v_case,v_inv.resident_id,v_inv.llc_id,v_inv.payer_alias_id,v_today-5,'phone','spoke_to_rp',0,'Proof Collector','proof call');

  -- A. billing-side payment is credited to the collector
  insert into accounting_payment (llc_id,invoice_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status)
  values (v_inv.llc_id,v_inv.inv,v_inv.resident_id,v_inv.payer_alias_id,1.00,v_today,'check','PROOF-REF-1','posted') returning id into v_pay;
  select count(*) into v_n from collection_effort where collection_case_id=v_case and outcome='payment_received' and performed_by='Proof Collector' and notes like 'Auto-credited%';
  if v_n=1 then v_log:=v_log||'PASS A credited once; '; else v_fail:=v_fail+1; v_log:=v_log||'FAIL A n='||v_n||'; '; end if;

  -- B. a second row of the same payment event adds no second effort
  insert into accounting_payment (llc_id,invoice_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status)
  values (v_inv.llc_id,v_inv.inv,v_inv.resident_id,v_inv.payer_alias_id,1.00,v_today,'check','PROOF-REF-1','posted');
  select count(*) into v_n from collection_effort where collection_case_id=v_case and outcome='payment_received' and notes like 'Auto-credited%';
  if v_n=1 then v_log:=v_log||'PASS B same event not duplicated; '; else v_fail:=v_fail+1; v_log:=v_log||'FAIL B n='||v_n||'; '; end if;

  -- C. the queue's own post-then-log call for the same payment returns the existing effort
  v_out := public.log_collection_effort(v_case,'phone','payment_received',1.00,null,null,null,'Proof Collector',null,'proof',v_today,false);
  select count(*) into v_n from collection_effort where collection_case_id=v_case and outcome='payment_received';
  if (v_out->>'deduped')='true' and v_n=1 then v_log:=v_log||'PASS C queue log deduped; '; else v_fail:=v_fail+1; v_log:=v_log||'FAIL C n='||v_n||' '||v_out::text||'; '; end if;

  -- D. window: a payment dated 22 days after the last real attempt is not credited
  select count(*) into v_cnt_before from collection_effort where collection_case_id=v_case and outcome='payment_received';
  insert into accounting_payment (llc_id,invoice_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status)
  values (v_inv.llc_id,v_inv.inv,v_inv.resident_id,v_inv.payer_alias_id,1.00,v_today+17,'check','PROOF-REF-LATE','posted');
  select count(*) into v_n from collection_effort where collection_case_id=v_case and outcome='payment_received';
  if v_n=v_cnt_before then v_log:=v_log||'PASS D 22 days after last attempt not credited; '; else v_fail:=v_fail+1; v_log:=v_log||'FAIL D; '; end if;
  insert into accounting_payment (llc_id,invoice_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status)
  values (v_inv.llc_id,v_inv.inv,v_inv.resident_id,v_inv.payer_alias_id,1.00,v_today+16,'check','PROOF-REF-EDGE','posted');
  select count(*) into v_n from collection_effort where collection_case_id=v_case and outcome='payment_received';
  if v_n=v_cnt_before+1 then v_log:=v_log||'PASS D2 21 days after is credited; '; else v_fail:=v_fail+1; v_log:=v_log||'FAIL D2 n='||v_n||'; '; end if;

  -- E. MasterCare is never credited
  select c.id, ai.id inv, ai.resident_id, ai.payer_alias_id, ai.llc_id into r
    from collection_case c join accounting_invoice ai on ai.resident_id=c.resident_id and ai.payer_alias_id=c.payer_alias_id
    join payer_alias pa on pa.id=c.payer_alias_id
   where c.status<>'closed' and ai.balance>5 and ai.status not in ('paid','void') and coalesce(ai.is_soft_deleted,false)=false
     and (pa.collections_track='mastercare' or pa.canonical ilike '%mastercare%') limit 1;
  if r.id is null then v_log:=v_log||'SKIP E no open MasterCare case; ';
  else
    insert into collection_effort (collection_case_id,resident_id,llc_id,payer_alias_id,contact_date,contact_method,outcome,amount_collected,performed_by,notes)
    values (r.id,r.resident_id,r.llc_id,r.payer_alias_id,v_today-2,'phone','spoke_to_rp',0,'Proof Collector','proof call');
    insert into accounting_payment (llc_id,invoice_id,resident_id,payer_alias_id,amount,payment_date,method,reference_number,status)
    values (r.llc_id,r.inv,r.resident_id,r.payer_alias_id,1.00,v_today,'ach','PROOF-MC','posted');
    select count(*) into v_n from collection_effort where collection_case_id=r.id and outcome='payment_received';
    if v_n=0 then v_log:=v_log||'PASS E MasterCare not credited; '; else v_fail:=v_fail+1; v_log:=v_log||'FAIL E n='||v_n||'; '; end if;
  end if;

  -- F. grants and window
  if public.collections_credit_window_days()=21 and not has_function_privilege('anon','public.credit_collector_for_payment()','execute')
     and not has_function_privilege('anon','public.log_collection_effort(uuid,text,text,numeric,numeric,date,text,text,uuid,text,date,boolean)','execute')
    then v_log:=v_log||'PASS F window 21, anon cannot execute; '; else v_fail:=v_fail+1; v_log:=v_log||'FAIL F; '; end if;

  raise exception 'PROOF fail=% :: %', v_fail, v_log;
end $$;
