-- A Voice for Seniors: every bill and every form line, each compared with a total worked out by hand.
set timezone = 'UTC';
insert into facility (id,name,llc_id,address,phone,licensee_name) values
 ('f0000000-0000-0000-0000-00000000000a','#1 Sample Home','LLC-A','1 Sample St, Sacramento, CA 95800','916-555-0100','Sample Licensee'),
 ('f0000000-0000-0000-0000-00000000000b','#2 Second Home','LLC-B','2 Sample St, Sacramento, CA 95800','916-555-0101','Second Licensee');
insert into room values ('a0000000-0000-0000-0000-00000000000a','f0000000-0000-0000-0000-00000000000a'),('a0000000-0000-0000-0000-00000000000b','f0000000-0000-0000-0000-00000000000b');
create temp table cases (tag text, act text, rate numeric, holds jsonb, expect numeric[]);
-- holds: [reason, start, end, status] in Pacific. December has 31 days, start date Dec 1, rate $150 a day.
insert into cases values
 ('01 whole month home','monthly',150,'[]','{4650}'),
 ('02 out 10th, back 15th (4 full days)','monthly',150,'[["admitted_hospital","2026-12-10 14:00","2026-12-15 11:00","returned"]]','{4050}'),
 ('03 ER, back same day','monthly',150,'[["emergency_room","2026-12-10 08:00","2026-12-10 22:00","returned"]]','{4650}'),
 ('04 out overnight, back next day','monthly',150,'[["emergency_room","2026-12-10 23:30","2026-12-11 06:00","returned"]]','{4650}'),
 ('05 out 28th, still out','monthly',150,'[["emergency_room","2026-12-28 09:00",null,"active"]]','{4200}'),
 ('06 out since Nov 20, back Dec 5','monthly',150,'[["admitted_hospital","2026-11-20 09:00","2026-12-05 09:00","returned"]]','{4050}'),
 ('07 ER becomes SNF, two holds back to back','monthly',150,'[["emergency_room","2026-12-03 09:00","2026-12-06 12:00","returned"],["discharged_snf","2026-12-06 12:00","2026-12-12 12:00","returned"]]','{3450}'),
 ('08 the same stay entered twice','monthly',150,'[["emergency_room","2026-12-10 14:00","2026-12-15 11:00","returned"],["admitted_hospital","2026-12-11 09:00","2026-12-14 11:00","returned"]]','{4050}'),
 ('09 AWOL and signed out do not pause','monthly',150,'[["awol_elopement","2026-12-03 09:00","2026-12-08 09:00","returned"],["signed_out_self","2026-12-20 09:00","2026-12-24 09:00","returned"]]','{4650}'),
 ('10 two separate stays','monthly',150,'[["emergency_room","2026-12-03 09:00","2026-12-05 09:00","returned"],["admitted_hospital","2026-12-20 09:00","2026-12-24 09:00","returned"]]','{4050}'),
 ('11 end typed before start is ignored','monthly',150,'[["emergency_room","2026-12-10 14:00","2026-12-10 02:00","returned"]]','{4650}'),
 ('12 away the whole month','monthly',150,'[["admitted_hospital","2026-11-15 09:00",null,"active"]]','{0}'),
 ('13 late evening Pacific is that day','monthly',150,'[["admitted_hospital","2026-12-10 23:00","2026-12-15 23:00","returned"]]','{4050}'),
 ('14 moves homes on the 18th, no stay','transfer',150,'[]','{2550,2100}'),
 ('15 moves homes on the 18th while out 14th-20th','transfer',150,'[["admitted_hospital","2026-12-14 23:00","2026-12-20 10:00","returned"]]','{2100,1800}'),
 ('16 discharged the 20th, home until then','discharge',150,'[]','{3000}'),
 ('17 discharged the 20th from the hospital, out since 15th','discharge',150,'[["admitted_hospital","2026-12-15 10:00",null,"active"]]','{2250}'),
 ('18 discharged the 20th, stay 5th-9th','discharge',150,'[["admitted_hospital","2026-12-05 10:00","2026-12-09 10:00","returned"]]','{2550}'),
 ('19 rate with cents, out 10th-15th','monthly',148.35,'[["admitted_hospital","2026-12-10 14:00","2026-12-15 11:00","returned"]]','{4005.45}');
create temp table got (tag text, seq int, inv uuid);
do $$
declare c record; h jsonb; r uuid; b uuid; b2 uuid; p uuid; av uuid := (select id from payer_alias where canonical='a_voice_for_seniors');
begin
 for c in select * from cases order by tag loop
  r := gen_random_uuid(); b := gen_random_uuid(); b2 := gen_random_uuid(); p := gen_random_uuid();
  insert into resident (id,first_name,last_name,assigned_facility_id) values (r,'Test','Case '||left(c.tag,2),'f0000000-0000-0000-0000-00000000000a');
  insert into insurance_policy (resident_id,policy_name,policy_number) values (r,'Anthem Blue Cross (Medi-Cal)','TEST'||left(c.tag,2));
  insert into bed values (b,'a0000000-0000-0000-0000-00000000000a','occupied'),(b2,'a0000000-0000-0000-0000-00000000000b','vacant');
  insert into assignment (resident_id,bed_id,start_date,status) values (r,b,'2026-12-01','active');
  insert into billing_profile (id,resident_id,payer_alias_id,payer_name,rate_amount,rate_type,start_date,next_invoice_date)
   values (p,r,av,'A Voice for Seniors',c.rate,'daily','2026-12-01','2026-12-31');
  for h in select * from jsonb_array_elements(c.holds) loop insert into resident_hold_event (resident_id,status,hold_reason,hold_start,hold_end)
   values (r,h->>3,h->>0,(h->>1)::timestamp at time zone 'America/Los_Angeles',(h->>2)::timestamp at time zone 'America/Los_Angeles'); end loop;
  if c.act='monthly' then perform generate_invoices_for_profile(p,'2026-12-31');
  elsif c.act='transfer' then
   update assignment set end_date='2026-12-17',status='completed' where resident_id=r; insert into assignment (resident_id,bed_id,start_date,status) values (r,b2,'2026-12-18','active');
   perform generate_transfer_final_invoice(r,'f0000000-0000-0000-0000-00000000000a','2026-12-18','2026-12-18'); perform generate_invoices_for_profile(p,'2026-12-31');
  else perform discharge_resident(r,'2026-12-20'); end if;
  insert into got select c.tag, row_number() over (order by period_start), id from accounting_invoice where resident_id=r;
 end loop;
end $$;
\pset format unaligned
\echo == every invoice ==
select g.tag, ai.period_start||' to '||ai.period_end period, li.quantity units, li.unit_price rate, ai.total, ai.due_date-ai.date terms, ai.delivery_status, f->>'ok' form_ok, coalesce(f->>'error','') err
 from got g join accounting_invoice ai on ai.id=g.inv join invoice_line_item li on li.invoice_id=ai.id cross join lateral payer_invoice_form_data(ai.id) f order by 1,2;
\echo == form lines ==
select g.tag, l->>'start' s, l->>'end' e, l->>'days' units, l->>'rate' rate, l->>'amount' amt, l->>'hospital' hosp from got g cross join lateral payer_invoice_form_data(g.inv) f cross join lateral jsonb_array_elements(f->'lines') l order by 1,2;
do $$ declare n int; begin
 select count(*) into n from (select c.tag, c.expect, array_agg(ai.total order by g.seq) t, bool_and((payer_invoice_form_data(ai.id)->>'ok')::boolean) ok,
    bool_and((select sum((l->>'amount')::numeric) from jsonb_array_elements(payer_invoice_form_data(ai.id)->'lines') l) = ai.total) s
   from cases c left join got g using (tag) left join accounting_invoice ai on ai.id=g.inv group by 1,2) x
  where x.t is distinct from x.expect or not x.ok or not x.s;
 if n>0 then raise exception '% case(s) do not match the hand totals', n; end if; end $$;
\echo all cases match the hand totals and every form adds up to its invoice
-- refusals
do $$ declare v uuid; f jsonb; begin
 select inv into v from got where tag like '01%';
 update accounting_invoice set total=total+1 where id=v; f:=payer_invoice_form_data(v); if (f->>'ok')::boolean then raise exception 'wrong total accepted'; end if;
 update accounting_invoice set total=total-1 where id=v; update insurance_policy set policy_number=' ' where policy_number='TEST01'; f:=payer_invoice_form_data(v); if (f->>'ok')::boolean then raise exception 'missing ID accepted'; end if;
 update insurance_policy set policy_number='TEST01' where policy_number=' '; insert into invoice_line_item (invoice_id,unit_price) values (v,1); f:=payer_invoice_form_data(v); if (f->>'ok')::boolean then raise exception 'two lines accepted'; end if;
 if has_function_privilege('authenticated','payer_invoice_form_data(uuid)','execute') or has_function_privilege('anon','hospital_unpaid_days(date,date,jsonb)','execute') then raise exception 'too open'; end if;
end $$;
\echo refusals hold; form data is service_role only

-- a hospital date entered after the bill: one alert with both amounts, the invoice untouched, and it closes itself
do $$ declare v uuid; r uuid; n int; d text; begin
 if exists (select 1 from system_alert where alert_type='hospital_days_after_bill') then raise exception 'alert raised for a bill that was right'; end if;
 select g.inv, i.resident_id into v, r from got g join accounting_invoice i on i.id=g.inv where g.tag like '01%';
 delete from invoice_line_item where invoice_id=v and unit_price=1;
 insert into resident_hold_event (resident_id,status,hold_reason,hold_start) values (r,'active','admitted_hospital','2026-12-29 09:00-08');
 select count(*), max(description) into n, d from system_alert where source_entity_id=v::text and resolved_at is null;
 if n<>1 or d not like '%$4650.00%$4350.00 (2 hospital%' then raise exception 'wrong alert: % %', n, d; end if;
 update resident_hold_event set hold_end='2026-12-31 14:00-08', status='returned' where resident_id=r;
 select count(*), max(description) into n, d from system_alert where source_entity_id=v::text and resolved_at is null;
 if n<>1 or d not like '%$4500.00 (1 hospital%' then raise exception 'alert not refreshed: % %', n, d; end if;
 if (select total from accounting_invoice where id=v)<>4650 then raise exception 'invoice changed'; end if;
 update resident_hold_event set hold_reason='signed_out_self' where resident_id=r;
 if exists (select 1 from system_alert where source_entity_id=v::text and resolved_at is null) then raise exception 'alert did not close'; end if;
 -- a real alert outlives the discharge, and days after the resident left are never counted
 update resident_hold_event set hold_reason='admitted_hospital' where resident_id=r;
 perform discharge_resident(r,'2027-01-02');
 if not exists (select 1 from system_alert where source_entity_id=v::text and resolved_at is null) then raise exception 'discharge closed the alert'; end if;
 update resident set discharge_date='2026-12-20' where id=r; update resident_hold_event set hold_start='2026-12-10 09:00-08' where resident_id=r;
 select max(description) into d from system_alert where source_entity_id=v::text and resolved_at is null;
 if d not like '%$1500.00 (10 hospital%' then raise exception 'days after leaving counted: %', d; end if;
 if payer_invoice_form_data(v)->>'error' not like '%left on 2026-12-20%' then raise exception 'form past discharge accepted'; end if;
end $$;
\echo a date changed after the bill raises one alert, never edits the invoice, and the alert closes when the dates agree
