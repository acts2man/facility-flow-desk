-- Rolled-back proof for 20261216010000_note_snooze_manager_approval.sql. Run AFTER the migration text in the same
-- batch (assemble.sh). Always ends in RAISE EXCEPTION, so nothing is kept. Uses real logins found by ROLE at run time.
do $proof$
declare
  fu uuid; n_type text; v_res uuid;
  u_req uuid; u_exec uuid; u_pa uuid;
  r jsonb; v_out text := ''; v_fail int := 0; v_cnt int; v_c int;
begin
  -- an open follow-up, pushed to 4 snoozes as the table owner (not a signed-in write)
  select f.id, n.note_type, f.resident_id into fu, n_type, v_res
    from note_follow_up f join resident_note n on n.id = f.note_id
   where f.status = 'open' and n.deleted_at is null order by f.created_at limit 1;
  update note_follow_up set snooze_count = 4, manager_approval_granted = false, approval_requested = false where id = fu;

  -- requester: an active RSC who may use this note type; approver: an active executive director; outsider: a placement agent
  select up.id into u_req from user_profile up join functional_assignment fa on lower(fa.user_email)=lower(up.email)
   where up.is_active and normalize_role(fa.assigned_role)='resident_services_coordinator'
     and note_type_allowed('resident_services_coordinator', n_type) limit 1;
  select up.id into u_exec from user_profile up join functional_assignment fa on lower(fa.user_email)=lower(up.email)
   where up.is_active and normalize_role(fa.assigned_role)='executive_director' and up.id <> u_req limit 1;
  select up.id into u_pa from user_profile up join functional_assignment fa on lower(fa.user_email)=lower(up.email)
   where up.is_active and normalize_role(fa.assigned_role)='placement_agent' limit 1;
  if fu is null or u_req is null or u_exec is null then raise exception 'SETUP missing fu=% req=% exec=%', fu, u_req, u_exec; end if;
  update note_follow_up set assigned_to_user_id = u_req, assigned_to_role = null where id = fu;

  -- 1. requester snoozes at 4: refused
  perform set_config('request.jwt.claims', json_build_object('sub',u_req,'role','authenticated')::text, true);
  set local role authenticated;
  r := note_snooze_follow_up(fu, (now() at time zone 'America/Los_Angeles')::date + 7, 'other', 'proof');
  v_out := v_out || format(E'1 snooze at 4 without approval -> %s\n', r);
  if r->>'error' is distinct from 'manager_approval_required' then v_fail := v_fail + 1; end if;
  -- 2. request
  r := note_request_snooze_approval(fu);
  v_out := v_out || format(E'2 request -> %s\n', r);
  if (r->>'success') is distinct from 'true' or coalesce((r->>'notified')::int,0) < 1 then v_fail := v_fail + 1; end if;
  -- 3. second request
  r := note_request_snooze_approval(fu);
  v_out := v_out || format(E'3 second request -> %s\n', r);
  if r->>'error' is distinct from 'approval_already_requested' then v_fail := v_fail + 1; end if;
  -- 4. requester decides own
  r := note_decide_snooze_approval(fu, true, null);
  v_out := v_out || format(E'4 requester approves own -> %s\n', r);
  if r->>'error' is distinct from 'not_authorized' then v_fail := v_fail + 1; end if;
  select count(*) into v_c from note_snooze_approvals_i_can_decide(v_res) x where x = fu;
  v_out := v_out || format(E'4b requester sees it as decidable: %s\n', v_c);
  if v_c <> 0 then v_fail := v_fail + 1; end if;
  reset role;

  -- 5. placement agent (not an approver)
  if u_pa is not null then
    perform set_config('request.jwt.claims', json_build_object('sub',u_pa,'role','authenticated')::text, true);
    set local role authenticated;
    r := note_decide_snooze_approval(fu, true, null);
    v_out := v_out || format(E'5 placement agent approves -> %s\n', r);
    if r->>'error' is distinct from 'not_authorized' then v_fail := v_fail + 1; end if;
    reset role;
  end if;

  -- 6. executive director approves
  perform set_config('request.jwt.claims', json_build_object('sub',u_exec,'role','authenticated')::text, true);
  set local role authenticated;
  select count(*) into v_c from note_snooze_approvals_i_can_decide(v_res) x where x = fu;
  v_out := v_out || format(E'6a exec sees it as decidable: %s\n', v_c);
  if v_c <> 1 then v_fail := v_fail + 1; end if;
  r := note_decide_snooze_approval(fu, true, 'proof');
  v_out := v_out || format(E'6 exec approves -> %s\n', r);
  if (r->>'success') is distinct from 'true' then v_fail := v_fail + 1; end if;
  reset role;
  select count(*) into v_cnt from system_alert where alert_type='note_snooze_approval_requested' and source_entity_id=fu::text and resolved_at is null;
  v_out := v_out || format(E'6b open approver alerts after decision: %s\n', v_cnt);
  if v_cnt <> 0 then v_fail := v_fail + 1; end if;
  select count(*) into v_cnt from system_alert where alert_type='note_snooze_approval_decided' and source_entity_id=fu::text and assigned_to_user_id=u_req::text;
  v_out := v_out || format(E'6c requester told: %s\n', v_cnt);
  if v_cnt <> 1 then v_fail := v_fail + 1; end if;

  -- 7. requester snoozes once (allowed), then again (refused)
  perform set_config('request.jwt.claims', json_build_object('sub',u_req,'role','authenticated')::text, true);
  set local role authenticated;
  r := note_snooze_follow_up(fu, (now() at time zone 'America/Los_Angeles')::date + 7, 'other', 'proof');
  v_out := v_out || format(E'7 snooze with approval -> %s\n', r);
  if (r->>'success') is distinct from 'true' then v_fail := v_fail + 1; end if;
  r := note_snooze_follow_up(fu, (now() at time zone 'America/Los_Angeles')::date + 8, 'other', 'proof');
  v_out := v_out || format(E'8 next snooze -> %s\n', r);
  if r->>'error' is distinct from 'manager_approval_required' then v_fail := v_fail + 1; end if;
  -- 9. a direct UPDATE that grants approval still matches nothing (no update policy / grant)
  begin
    update note_follow_up set manager_approval_granted = true where id = fu;
    get diagnostics v_cnt = row_count;
    v_out := v_out || format(E'9 direct grant rows: %s\n', v_cnt);
    if v_cnt <> 0 then v_fail := v_fail + 1; end if;
  exception when insufficient_privilege then v_out := v_out || E'9 direct grant refused (42501)\n';
  end;
  reset role;
  select snooze_count into v_cnt from note_follow_up where id = fu;
  v_out := v_out || format(E'10 final snooze_count: %s\n', v_cnt);
  if v_cnt <> 5 then v_fail := v_fail + 1; end if;

  -- 11. anon / authenticated execute rights
  v_out := v_out || format(E'11 anon decide=%s anon request=%s auth helper can_decide=%s auth decide=%s\n',
    has_function_privilege('anon','public.note_decide_snooze_approval(uuid,boolean,text)','execute'),
    has_function_privilege('anon','public.note_request_snooze_approval(uuid)','execute'),
    has_function_privilege('authenticated','public.note_snooze_can_decide(uuid)','execute'),
    has_function_privilege('authenticated','public.note_decide_snooze_approval(uuid,boolean,text)','execute'));
  if has_function_privilege('anon','public.note_decide_snooze_approval(uuid,boolean,text)','execute')
     or has_function_privilege('authenticated','public.note_snooze_can_decide(uuid)','execute')
     or not has_function_privilege('authenticated','public.note_decide_snooze_approval(uuid,boolean,text)','execute') then
    v_fail := v_fail + 1; end if;

  raise exception E'PROOF (rolled back) failures=%\n%', v_fail, v_out;
end $proof$;
