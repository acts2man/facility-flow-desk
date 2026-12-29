-- MasterCare and other payers, before and after the migration: the runner diffs this output. Monthly, transfer and
-- discharge bills across 14 shapes of time away, including the clock-change weekend.
set timezone = 'UTC';
insert into facility (id,name,llc_id,address) values ('f0000000-0000-0000-0000-00000000000a','#1 Old Home','LLC-A','1 A St'),('f0000000-0000-0000-0000-00000000000b','#2 New Home','LLC-B','2 B St');
insert into room values ('a0000000-0000-0000-0000-00000000000a','f0000000-0000-0000-0000-00000000000a'),('a0000000-0000-0000-0000-00000000000b','f0000000-0000-0000-0000-00000000000b');
insert into payer_alias (id,alias,canonical,billing_type,hold_adjustment_type,invoice_schedule,billing_period_direction,payment_terms_days) values
 ('c0000000-0000-0000-0000-000000000001','MasterCare Long-Term','mastercare_long_term','usage_based','long_term_rules','last_day_of_month','reverse',45),
 ('c0000000-0000-0000-0000-000000000002','MasterCare Recuperative','mastercare_recuperative','usage_based','recuperative_rules','last_day_of_month','reverse',45),
 ('c0000000-0000-0000-0000-000000000003','ILS','ils','usage_based','none','last_day_of_month','reverse',30);
create temp table shapes (tag text, reason text, s timestamp, e timestamp, st text);
insert into shapes values
 ('none',null,null,null,null),('er-3','emergency_room','2026-11-05 14:00','2026-11-08 09:00','returned'),
 ('hosp-20','admitted_hospital','2026-11-02 02:00','2026-11-22 23:30','returned'),('snf-open','discharged_snf','2026-10-01 10:00',null,'active'),
 ('awol','awol_elopement','2026-11-10 10:00','2026-11-14 10:00','returned'),('prior-month','emergency_room','2026-10-28 22:00','2026-11-04 07:00','returned'),
 ('dst','admitted_hospital','2026-10-31 23:30','2026-11-01 01:30','returned'),('closed','admitted_hospital','2026-11-20 10:00','2026-11-25 23:59:59','closed');
do $$
declare s record; a uuid; act text; r uuid; b uuid; b2 uuid; p uuid;
begin
 for a in select id from payer_alias where canonical in ('mastercare_long_term','mastercare_recuperative','ils') order by id loop
 foreach act in array array['monthly','transfer','discharge'] loop
 for s in select * from shapes order by tag loop
  r := gen_random_uuid(); b := gen_random_uuid(); b2 := gen_random_uuid(); p := gen_random_uuid();
  insert into resident (id,first_name,last_name,assigned_facility_id) values (r, (select canonical from payer_alias where id=a)||'/'||act||'/'||s.tag,'x','f0000000-0000-0000-0000-00000000000a');
  insert into bed values (b,'a0000000-0000-0000-0000-00000000000a','occupied'),(b2,'a0000000-0000-0000-0000-00000000000b','vacant');
  insert into assignment (resident_id,bed_id,start_date,status) values (r,b,'2026-10-01','active');
  insert into billing_profile (id,resident_id,payer_alias_id,payer_name,rate_amount,rate_type,start_date,next_invoice_date)
   values (p,r,a,'p',case when a='c0000000-0000-0000-0000-000000000002' then 170 else 6100 end, case when a='c0000000-0000-0000-0000-000000000002' then 'daily' else 'monthly' end,'2026-10-01','2026-11-30');
  insert into accounting_invoice (llc_id,billing_profile_id,payer_alias_id,resident_id,number,period_start,period_end,total,balance,status) values ('LLC-A',p,a,r,'PRIOR','2026-10-01','2026-10-31',1,0,'paid');
  if s.reason is not null then insert into resident_hold_event (resident_id,status,hold_reason,hold_start,hold_end)
   values (r,s.st,s.reason,s.s at time zone 'America/Los_Angeles',s.e at time zone 'America/Los_Angeles'); end if;
  if act='monthly' then perform generate_invoices_for_profile(p,'2026-11-30');
  elsif act='transfer' then
   update assignment set end_date='2026-11-17',status='completed' where resident_id=r; insert into assignment (resident_id,bed_id,start_date,status) values (r,b2,'2026-11-18','active');
   perform generate_transfer_final_invoice(r,'f0000000-0000-0000-0000-00000000000a','2026-11-18','2026-11-18');
   perform generate_invoices_for_profile(p,'2026-11-30');
  else perform discharge_resident(r,'2026-11-25'); end if;
 end loop; end loop; end loop;
end $$;
select r.first_name, ai.llc_id, ai.period_start, ai.period_end, ai.total, ai.delivery_status, regexp_replace(ai.notes,'on \d+/\d+/\d+','') n, li.description, li.quantity, li.unit_price, li.amount
 from accounting_invoice ai join resident r on r.id=ai.resident_id join invoice_line_item li on li.invoice_id=ai.id order by 1,3;
