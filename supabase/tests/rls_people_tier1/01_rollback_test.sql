-- PEOPLE LANE PR 1 proof. Run as ONE batch:  BEGIN; <migration *_rls_people_tier0_tier1.sql>; <this DO block>; ROLLBACK.
-- The block always ends in RAISE EXCEPTION, so nothing persists even if the ROLLBACK is forgotten. The exception text is the report.
--
-- Seats. Active logins exist only for: executive_director, app_manager, office_manager, compliance_manager, accounting_manager,
-- placement_agent. Each is tested as ONE REAL active login (own auth.uid() through request.jwt.claims, role authenticated),
-- preferring a login with no tab grants and NO additional roles (an additional role legitimately widens a gate: the live accounting
-- manager also holds a placement/pipeline role, so it is not a clean test of the accounting_manager seat; a pure one is simulated instead). caregiver, home_admin, home_director, resident_services_coordinator and it_department
-- have NO active login on 2026-11-26, so they are SIMULATED inside this rolled-back block (a throwaway auth user + profile +
-- functional_assignment, all rolled back). The report says SIM or REAL for every seat. "View as" cannot do this: it never changes the DB session.
do $t$
declare
  v_pass int := 0; v_fail int := 0; v_rep text := '';
  seat text; v_uid uuid; v_email text; i int; t text; n bigint; tot bigint; rc bigint; got boolean; exp boolean;
  v_src text; v_payload jsonb; v_sqlstate text; v_res jsonb; v_log uuid; v_other uuid;
  seats text[] := array['executive_director','app_manager','office_manager','compliance_manager','accounting_manager',
                        'placement_agent','resident_services_coordinator','it_department','home_director','home_admin','caregiver'];
  uids jsonb := '{}'; srcs jsonb := '{}';
  -- gate order: admin, security, docs, pipeline
  gates text[] := array['can_read_people_admin_data','can_read_security_logs','can_read_placement_assessment_documents','can_access_pipeline'];
  gm jsonb := '{
   "executive_director":            [true,true,true,true],
   "app_manager":                   [true,true,true,true],
   "office_manager":                [true,false,true,true],
   "compliance_manager":            [true,false,true,true],
   "resident_services_coordinator": [false,false,true,true],
   "accounting_manager":            [false,false,true,false],
   "placement_agent":               [false,false,true,true],
   "it_department":                 [false,true,false,false],
   "home_director":                 [false,false,false,false],
   "home_admin":                    [false,false,false,false],
   "caregiver":                     [false,false,false,false]
  }';
  -- table -> read gate index (0..3) ; write gate index or -1 = no client write
  tabs text[][] := array[
    ['resend_inbound_webhook_log','0','-1'],['ai_query_log','0','-1'],
    ['lic602_alert','0','0'],['lic603_alert','0','0'],['lic625_alert','0','0'],['insurance_alert','0','0'],
    ['security_alert','1','1'],['ssn_access_log','1','-1'],['impersonation_log','1','-2'],
    ['assessment_schedule','3','3'],['rcfe_assessment','3','3'],['mental_health_assessment','3','3'],['dementia_assessment','3','3'],
    ['heavy_care_assessment','3','3'],['placement_decision','3','3'],['wrap_packet','3','3'],
    ['pre_assessment','2','3'],['in_person_assessment','2','3'],['medical_assessment','2','3']];
  tier0 text[] := array[
    'accounting_customer', 'accounting_invoice', 'accounting_payment', 'activity_log', 'ai_knowledge', 'ai_query_log', 'app_config',
    'assessment_schedule', 'assignment', 'backfill_plan', 'bank_account', 'bank_payment_match', 'bank_statement_balance',
    'bank_transaction', 'bed', 'bed_lease_facility', 'billing_audit_log', 'billing_contact', 'billing_entity', 'billing_flag',
    'billing_flag_group', 'budget_alert', 'care_home', 'care_home_file', 'care_note', 'cash_allocation_rule', 'collection_case',
    'collection_effort', 'communication_attachment', 'communication_contact', 'communication_draft', 'communication_folder',
    'communication_message', 'communication_thread', 'communication_thread_folder', 'communication_thread_read_state',
    'dementia_assessment', 'disbursement_batch', 'disbursement_entry', 'document_template', 'expense_category', 'facility',
    'facility_association', 'facility_document', 'facility_insurance_policy', 'facility_lease', 'facility_lease_payment',
    'facility_maintenance', 'facility_service_contract', 'facility_utility_account', 'functional_assignment', 'health_flag',
    'heavy_care_assessment', 'holidays', 'impersonation_log', 'in_person_assessment', 'incident_report', 'income_pathway',
    'income_pathway_step', 'insurance_alert', 'insurance_policy', 'intercompany_reason', 'invoice_line_item',
    'invoice_pending_payment', 'invoice_sequence', 'kb_acknowledgment', 'lead', 'lic602_alert', 'lic602_record', 'lic603_alert',
    'lic603_record', 'lic625_alert', 'lic625_record', 'llc', 'llc_audit_log', 'llc_sender', 'medical_assessment', 'medication',
    'medication_log', 'mental_health_assessment', 'note_follow_up', 'overage_request', 'partner_facility',
    'pay_portal_client_error', 'payment_allocation', 'placement_decision', 'pni_payment', 'pre_assessment', 'rcfe_assessment',
    'resend_inbound_webhook_log', 'resident', 'resident_alert', 'resident_billing_flag', 'resident_document',
    'resident_health_flag', 'resident_hold_event', 'resident_income_pathway', 'resident_income_step', 'resident_note',
    'resident_stay', 'room', 'security_alert', 'ssn_access_log', 'staff', 'staff_loan_event', 'staff_role_assignment',
    'support_ticket', 'system_alert', 'task_reassignment_request', 'ticket_attachment', 'ticket_message', 'ticket_seen',
    'timecard', 'title22_condition', 'transaction_allocation', 'transport_driver', 'user_coverage', 'user_facility_access',
    'user_profile', 'vendor_rule', 'wrap_packet'];
begin
  -- 1. TIER 0: no authenticated TRUNCATE / REFERENCES / TRIGGER / MAINTAIN on any of the 121 tables
  v_src := '';
  foreach t in array tier0 loop
    if to_regclass('public.'||quote_ident(t)) is null then v_src := v_src||' MISSING:'||t; continue; end if;
    if has_table_privilege('authenticated', 'public.'||quote_ident(t), 'TRUNCATE')
       or has_table_privilege('authenticated', 'public.'||quote_ident(t), 'REFERENCES')
       or has_table_privilege('authenticated', 'public.'||quote_ident(t), 'TRIGGER')
       or has_table_privilege('authenticated', 'public.'||quote_ident(t), 'MAINTAIN') then
      v_fail := v_fail+1; v_rep := v_rep||' FAIL tier0 '||t||';';
    else v_pass := v_pass+1; end if;
    -- anon holds NO table privilege of any kind on any of the 121 (added at review)
    if exists (select 1 from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) pv where has_table_privilege('anon', 'public.'||quote_ident(t), pv))
    then v_fail := v_fail+1; v_rep := v_rep||' FAIL tier0 anon still holds a privilege on '||t||';';
    else v_pass := v_pass+1; end if;
  end loop;
  v_rep := v_rep || case when v_src='' then '' else ' [tier0 note:'||v_src||']' end;
  -- and the ordinary privileges the screens use are still there on a non-Tier-1 table (reads must not vanish)
  if has_table_privilege('authenticated','public.staff','SELECT') and has_table_privilege('authenticated','public.staff','UPDATE')
  then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||' FAIL staff privileges removed;'; end if;

  -- 2. TIER 1 structure
  for i in 1..array_length(tabs,1) loop
    t := tabs[i][1];
    if (select relrowsecurity from pg_class where oid=('public.'||t)::regclass) then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||' FAIL rls off '||t||';'; end if;
    if exists (select 1 from unnest(array['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) pv where has_table_privilege('anon','public.'||t,pv))
    then v_fail:=v_fail+1; v_rep:=v_rep||' FAIL anon privilege '||t||';'; else v_pass:=v_pass+1; end if;
    if exists (select 1 from unnest(array['TRUNCATE','REFERENCES','TRIGGER','MAINTAIN']) pv where has_table_privilege('authenticated','public.'||t,pv))
    then v_fail:=v_fail+1; v_rep:=v_rep||' FAIL authenticated dangerous privilege '||t||';'; else v_pass:=v_pass+1; end if;
    if exists (select 1 from pg_policies where schemaname='public' and tablename=t and (qual='true' or with_check='true'))
    then v_fail:=v_fail+1; v_rep:=v_rep||' FAIL open policy left '||t||';'; else v_pass:=v_pass+1; end if;
    if has_table_privilege('authenticated','public.'||t,'DELETE') then v_fail:=v_fail+1; v_rep:=v_rep||' FAIL delete grant '||t||';'; else v_pass:=v_pass+1; end if;
  end loop;

  -- 2b. every function this migration creates: nobody signed out, authenticated may run it (default privileges would have granted PUBLIC/anon)
  for t in select unnest(array['can_read_people_admin_data','can_read_security_logs','can_read_placement_assessment_documents']) loop
    if has_function_privilege('anon', ('public.'||t||'()')::regprocedure, 'EXECUTE')
       or exists (select 1 from pg_proc p, aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a where p.oid = ('public.'||t||'()')::regprocedure and a.grantee = 0)
    then v_fail:=v_fail+1; v_rep:=v_rep||' FAIL function open to anon/PUBLIC '||t||';'; else v_pass:=v_pass+1; end if;
    if has_function_privilege('authenticated', ('public.'||t||'()')::regprocedure, 'EXECUTE') then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||' FAIL function not executable by authenticated '||t||';'; end if;
  end loop;

  -- 3. seats: real where an active login exists, else simulated
  foreach seat in array seats loop
    select up.id, up.email into v_uid, v_email
      from user_profile up join functional_assignment fa on lower(fa.user_email)=lower(up.email)
     where up.is_active and normalize_role(fa.assigned_role)=seat
       and (case when jsonb_typeof(fa.additional_roles)='array' then jsonb_array_length(fa.additional_roles) else 0 end) = 0
     order by (case when jsonb_typeof(up.tab_access)='array' then jsonb_array_length(up.tab_access) else 0 end), up.id limit 1;
    if v_uid is not null then
      uids := uids || jsonb_build_object(seat, v_uid); srcs := srcs || jsonb_build_object(seat,'REAL');
    else
      v_uid := gen_random_uuid(); v_email := 'zz-proof-'||seat||'@example.invalid';
      insert into auth.users (id, instance_id, aud, role, email) values (v_uid,'00000000-0000-0000-0000-000000000000','authenticated','authenticated',v_email);
      update user_profile set is_active = true where id = v_uid;
      insert into functional_assignment (user_email, assigned_role) values (v_email, seat);
      uids := uids || jsonb_build_object(seat, v_uid); srcs := srcs || jsonb_build_object(seat,'SIM');
    end if;
  end loop;

  -- 4. gate functions, per seat
  foreach seat in array seats loop
    perform set_config('request.jwt.claims', json_build_object('sub',uids->>seat,'role','authenticated')::text, true);
    perform set_config('role','authenticated',true);
    for i in 1..4 loop
      execute format('select public.%I()', gates[i]) into got;
      if got = ((gm->seat)->>(i-1))::boolean then v_pass:=v_pass+1;
      else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL gate %s %s got %s;',seat,gates[i],got); end if;
    end loop;
    perform set_config('role','postgres',true);
  end loop;

  -- 5. reads, per seat x table (row counts where the table has rows)
  for i in 1..array_length(tabs,1) loop
    t := tabs[i][1];
    execute format('select count(*) from public.%I', t) into tot;
    foreach seat in array seats loop
      exp := ((gm->seat)->>(tabs[i][2])::int)::boolean;
      if t='impersonation_log' then null; end if;
      perform set_config('request.jwt.claims', json_build_object('sub',uids->>seat,'role','authenticated')::text, true);
      perform set_config('role','authenticated',true);
      begin execute format('select count(*) from public.%I', t) into n;
      exception when insufficient_privilege then n := 0; end;
      perform set_config('role','postgres',true);
      if tot = 0 then continue; end if;
      if (exp and n = tot) or (not exp and n = 0) then v_pass:=v_pass+1;
      else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL read %s as %s saw %s of %s (expected %s);',t,seat,n,tot,exp); end if;
    end loop;
  end loop;

  -- 6. writes: UPDATE (existing row) and INSERT (copy of an existing row, id dropped), per seat
  for i in 1..array_length(tabs,1) loop
    t := tabs[i][1];
    continue when tabs[i][3] in ('-1','-2');
    execute format('select to_jsonb(x) - ''id'' from (select * from public.%I limit 1) x', t) into v_payload;
    foreach seat in array seats loop
      exp := ((gm->seat)->>(tabs[i][3])::int)::boolean;
      perform set_config('request.jwt.claims', json_build_object('sub',uids->>seat,'role','authenticated')::text, true);
      perform set_config('role','authenticated',true);
      if v_payload is not null then
        begin
          execute format('update public.%I set id = id where id = (select id from public.%I limit 1)', t, t);
          get diagnostics rc = row_count;
        exception when insufficient_privilege then rc := 0; end;
        if (exp and rc = 1) or (not exp and rc = 0) then v_pass:=v_pass+1;
        else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL update %s as %s rows=%s (expected allowed=%s);',t,seat,rc,exp); end if;
      end if;
      if v_payload is not null and t <> 'insurance_alert' then
        v_sqlstate := 'none';
        begin
          execute format('insert into public.%I select (jsonb_populate_record(null::public.%I, $1)).*', t, t) using v_payload;
        exception when others then v_sqlstate := sqlstate; end;
        -- allowed seat: ok or any NON-42501 error (a constraint on the copied row); denied seat: must be 42501
        if (exp and v_sqlstate <> '42501') or (not exp and v_sqlstate = '42501') then v_pass:=v_pass+1;
        else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL insert %s as %s state=%s (expected allowed=%s);',t,seat,v_sqlstate,exp); end if;
      end if;
      perform set_config('role','postgres',true);
    end loop;
  end loop;
  -- tables with no client insert / write at all: nobody, not even the top seats, may write or delete
  foreach t in array array['resend_inbound_webhook_log','ai_query_log','ssn_access_log','insurance_alert'] loop
    foreach seat in array array['executive_director','app_manager'] loop
      perform set_config('request.jwt.claims', json_build_object('sub',uids->>seat,'role','authenticated')::text, true);
      perform set_config('role','authenticated',true);
      v_sqlstate := 'none';
      begin execute format('delete from public.%I', t); exception when others then v_sqlstate := sqlstate; end;
      if v_sqlstate='42501' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL delete %s as %s state=%s;',t,seat,v_sqlstate); end if;
      if t <> 'insurance_alert' then
        v_sqlstate := 'none';
        begin execute format('update public.%I set id = id', t); exception when others then v_sqlstate := sqlstate; end;
        if v_sqlstate='42501' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL update %s as %s state=%s;',t,seat,v_sqlstate); end if;
      end if;
      perform set_config('role','postgres',true);
    end loop;
  end loop;

  -- 7. signed out (role anon): every Tier 1 table refuses
  perform set_config('role','anon',true);
  for i in 1..array_length(tabs,1) loop
    v_sqlstate := 'none';
    begin execute format('select count(*) from public.%I', tabs[i][1]) into n; exception when others then v_sqlstate := sqlstate; end;
    if v_sqlstate='42501' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL anon read %s state=%s;',tabs[i][1],v_sqlstate); end if;
  end loop;
  perform set_config('role','postgres',true);

  -- 8. impersonation: the SECURITY INVOKER functions still work for a person allowed to impersonate, and only for them
  perform set_config('request.jwt.claims', json_build_object('sub',uids->>'app_manager','role','authenticated')::text, true);
  perform set_config('role','authenticated',true);
  v_res := public.start_impersonation((uids->>'caregiver')::uuid);
  v_log := (v_res->>'log_id')::uuid;
  if v_log is not null then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||' FAIL start_impersonation as app_manager: '||v_res::text||';'; end if;
  v_res := public.log_impersonation_page_view(v_log, '/proof');
  select count(*) into n from public.impersonation_log where id = v_log and jsonb_array_length(coalesce(pages_viewed,'[]'::jsonb)) = 1;
  if n = 1 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||' FAIL log_impersonation_page_view did not write;'; end if;
  v_res := public.stop_impersonation(v_log);
  select count(*) into n from public.impersonation_log where id = v_log and ended_at is not null;
  if n = 1 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||' FAIL stop_impersonation did not write;'; end if;
  perform set_config('role','postgres',true);
  foreach seat in array array['office_manager','accounting_manager','placement_agent','caregiver','home_admin','home_director','it_department','resident_services_coordinator','compliance_manager'] loop
    perform set_config('request.jwt.claims', json_build_object('sub',uids->>seat,'role','authenticated')::text, true);
    perform set_config('role','authenticated',true);
    v_res := public.start_impersonation((uids->>'caregiver')::uuid);
    if v_res->>'error' = 'not_authorized' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s could start impersonation: %s;',seat,v_res::text); end if;
    -- a forged direct insert, and an edit of somebody else's row
    v_sqlstate := 'none';
    begin insert into public.impersonation_log (actor_user_id, actor_email, target_user_id, target_email) values ((uids->>seat)::uuid, 'x', (uids->>'caregiver')::uuid, 'y');
    exception when others then v_sqlstate := sqlstate; end;
    if v_sqlstate='42501' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s direct impersonation insert state=%s;',seat,v_sqlstate); end if;
    update public.impersonation_log set ended_at = now() where id = v_log;
    get diagnostics rc = row_count;
    if rc = 0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s edited another person''s impersonation row;',seat); end if;
    perform set_config('role','postgres',true);
  end loop;
  -- the app_manager cannot forge a row in another person's name
  perform set_config('request.jwt.claims', json_build_object('sub',uids->>'app_manager','role','authenticated')::text, true);
  perform set_config('role','authenticated',true);
  v_sqlstate := 'none';
  begin insert into public.impersonation_log (actor_user_id, actor_email, target_user_id, target_email) values ((uids->>'executive_director')::uuid, 'x', (uids->>'caregiver')::uuid, 'y');
  exception when others then v_sqlstate := sqlstate; end;
  if v_sqlstate='42501' then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||' FAIL app_manager forged an impersonation row in another actor''s name;'; end if;
  perform set_config('role','postgres',true);

  -- 9. ssn_access_log: every writer is SECURITY DEFINER and owned by a role that bypasses row security; one is exercised for real
  select count(*) into n from pg_proc p where p.pronamespace='public'::regnamespace and p.prokind='f' and not p.prosecdef
     and p.prosrc ~* 'insert\s+into\s+(public\.)?ssn_access_log';
  if n = 0 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL %s non-definer function writes ssn_access_log;',n); end if;
  select count(*) into n from pg_proc p join pg_roles r on r.oid=p.proowner where p.pronamespace='public'::regnamespace and p.prokind='f' and p.prosecdef
     and p.prosrc ~* 'insert\s+into\s+(public\.)?ssn_access_log' and r.rolbypassrls;
  if n >= 7 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep:=v_rep||format(' FAIL only %s definer writers owned by a bypass-RLS role;',n); end if;
  -- a real wrong-PIN and a real right-PIN call through the SECURITY DEFINER path, as app_manager (the PIN is set inside this rolled-back batch)
  select count(*) into tot from public.ssn_access_log;
  perform set_config('request.jwt.claims', json_build_object('sub',uids->>'app_manager','role','authenticated')::text, true);
  perform set_config('role','authenticated',true);
  begin v_res := public.set_ssn_pin(null, '739261'); exception when others then v_res := jsonb_build_object('raised', sqlerrm); end;
  v_rep := v_rep || format(' [set_ssn_pin -> %s]', left(v_res::text,60));
  begin v_res := public.verify_ssn_pin('111112', null::uuid, null::uuid, null::uuid); exception when others then v_res := jsonb_build_object('raised', sqlerrm); end;
  v_rep := v_rep || format(' [wrong pin -> %s]', left(v_res::text,60));
  begin v_res := public.verify_ssn_pin('739261', null::uuid, null::uuid, null::uuid); exception when others then v_res := jsonb_build_object('raised', sqlerrm); end;
  v_rep := v_rep || format(' [right pin -> %s]', left(v_res::text,60));
  perform set_config('role','postgres',true);
  select count(*) into n from public.ssn_access_log;
  if n >= tot + 2 then v_pass:=v_pass+1; else v_fail:=v_fail+1; v_rep := v_rep || format(' FAIL ssn_access_log rows %s -> %s (expected +2 from the two definer calls);', tot, n); end if;
  raise exception 'PEOPLE-TIER1 PROOF: pass=% fail=% | seats=% | %', v_pass, v_fail, srcs::text, case when v_fail=0 then 'ALL PASS' else v_rep end;
end
$t$;
