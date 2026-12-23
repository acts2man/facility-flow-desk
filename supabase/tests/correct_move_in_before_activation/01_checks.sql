-- Rolled-back proof for correct_move_in_before_activation. Run assemble.sh and
-- send its output as ONE statement batch: migration text first, then this
-- block, which always ends in RAISE EXCEPTION so nothing is kept.
do $proof$
declare
  c_exec   constant uuid := '7c46209b-2489-4f63-a2eb-8dacb8e0f1a0';  -- executive_director
  c_rsc    constant uuid := '2d118e7e-a3c5-43d1-930e-699a13c570e0';  -- resident_services_coordinator
  c_pa     constant uuid := '56359539-a9af-4918-92ba-e794e1e776f8';  -- placement_agent (not a billing writer)
  c_hd     constant uuid := '56e8c703-491b-4d22-98b5-cb982d92dd1a';  -- home_director
  v_pending uuid;       -- a resident with one active assignment and no billing yet
  v_billed  uuid;       -- a resident with a billing profile
  v_multi   uuid;       -- a resident with more than one assignment
  v_asg     public.assignment%rowtype;
  v_res_before date;
  v_r jsonb;
  v_pass int := 0; v_fail int := 0; v_msg text := '';
  v_audit_before int; v_audit_after int;
  v_bp_before text; v_bp_after text;

begin
  perform set_config('request.jwt.claims', '', true);

  select r.id into v_pending
    from public.resident r join public.assignment a on a.resident_id = r.id and a.status = 'active'
   where coalesce(r.is_soft_deleted,false) = false
     and (select count(*) from public.assignment x where x.resident_id = r.id) = 1
     and not exists (select 1 from public.billing_profile b where b.resident_id = r.id)
     and not exists (select 1 from public.accounting_invoice i where i.resident_id = r.id)
   limit 1;
  select b.resident_id into v_billed from public.billing_profile b
    join public.assignment a on a.resident_id = b.resident_id
   group by b.resident_id having count(distinct a.id) = 1 limit 1;
  select resident_id into v_multi from public.assignment group by resident_id having count(*) > 1 limit 1;
  if v_pending is null then raise exception 'PROOF SETUP: no pending resident found'; end if;

  select * into v_asg from public.assignment where resident_id = v_pending;
  select move_in_date into v_res_before from public.resident where id = v_pending;
  select md5(string_agg(t::text, '|' order by t.id)) into v_bp_before from public.billing_profile t;

  -- 1. anon / PUBLIC cannot execute
  if not has_function_privilege('anon', 'public.correct_move_in_before_activation(uuid,date,text,boolean)', 'execute')
     and not has_function_privilege('public', 'public.correct_move_in_before_activation(uuid,date,text,boolean)', 'execute')
     and has_function_privilege('authenticated', 'public.correct_move_in_before_activation(uuid,date,text,boolean)', 'execute')
  then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_msg := v_msg || ' [1 grants]'; end if;

  -- 2. no login -> 42501
  begin
    perform public.correct_move_in_before_activation(v_pending, v_asg.start_date - 1, null, true);
    v_fail := v_fail + 1; v_msg := v_msg || ' [2 no-login allowed]';
  exception when insufficient_privilege then v_pass := v_pass + 1; end;

  -- 3/4. placement agent and home director -> 42501
  perform set_config('request.jwt.claims', json_build_object('sub', c_pa, 'role', 'authenticated')::text, true);
  begin
    perform public.correct_move_in_before_activation(v_pending, v_asg.start_date - 1, null, true);
    v_fail := v_fail + 1; v_msg := v_msg || ' [3 placement agent allowed]';
  exception when insufficient_privilege then v_pass := v_pass + 1; end;
  perform set_config('request.jwt.claims', json_build_object('sub', c_hd, 'role', 'authenticated')::text, true);
  begin
    perform public.correct_move_in_before_activation(v_pending, v_asg.start_date - 1, null, true);
    v_fail := v_fail + 1; v_msg := v_msg || ' [4 home director allowed]';
  exception when insufficient_privilege then v_pass := v_pass + 1; end;

  -- 5. RSC dry run: ok, nothing written
  perform set_config('request.jwt.claims', json_build_object('sub', c_rsc, 'role', 'authenticated')::text, true);
  v_r := public.correct_move_in_before_activation(v_pending, v_asg.start_date - 1, 'proof', true);
  if (v_r->>'ok')::boolean and (v_r->>'dry_run')::boolean
     and (select start_date from public.assignment where id = v_asg.id) = v_asg.start_date
  then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_msg := v_msg || ' [5 dry run ' || v_r::text || ']'; end if;

  -- 6. billed resident refused
  if v_billed is not null then
    v_r := public.correct_move_in_before_activation(v_billed, current_date - 3, null, true);
    if not (v_r->>'ok')::boolean and v_r->>'error' like 'Billing is already set up%'
    then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_msg := v_msg || ' [6 billed ' || v_r::text || ']'; end if;
  end if;

  -- 7. multi-assignment resident refused
  v_r := public.correct_move_in_before_activation(v_multi, current_date - 3, null, true);
  if not (v_r->>'ok')::boolean and v_r->>'error' like '%bed assignments%'
  then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_msg := v_msg || ' [7 multi ' || v_r::text || ']'; end if;

  -- 8. out-of-range date refused
  v_r := public.correct_move_in_before_activation(v_pending, current_date - 400, null, true);
  if not (v_r->>'ok')::boolean then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_msg := v_msg || ' [8 range]'; end if;

  -- 9. bed overlap refused: an earlier, still-open assignment on the same bed
  insert into public.assignment (resident_id, bed_id, start_date, end_date, status)
  values (v_billed, v_asg.bed_id, v_asg.start_date - 60, v_asg.start_date - 2, 'completed');
  v_r := public.correct_move_in_before_activation(v_pending, v_asg.start_date - 5, null, true);
  if not (v_r->>'ok')::boolean and v_r->>'error' like 'That bed is still assigned%'
  then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_msg := v_msg || ' [9 overlap ' || v_r::text || ']'; end if;
  -- same-day hand-off allowed (other ends on the new date)
  v_r := public.correct_move_in_before_activation(v_pending, v_asg.start_date - 2, null, true);
  if (v_r->>'ok')::boolean then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_msg := v_msg || ' [10 handoff ' || v_r::text || ']'; end if;

  -- 11. real run as executive: both dates move, one assignment audit row, no billing row touched
  perform set_config('request.jwt.claims', json_build_object('sub', c_exec, 'role', 'authenticated')::text, true);
  select count(*) into v_audit_before from public.audit_log where entity_type = 'assignment' and entity_id = v_asg.id::text;
  v_r := public.correct_move_in_before_activation(v_pending, v_asg.start_date - 1, 'proof run', false);
  select count(*) into v_audit_after from public.audit_log where entity_type = 'assignment' and entity_id = v_asg.id::text;
  select md5(string_agg(t::text, '|' order by t.id)) into v_bp_after from public.billing_profile t;
  if (v_r->>'ok')::boolean
     and (select start_date from public.assignment where id = v_asg.id) = v_asg.start_date - 1
     and (select move_in_date from public.resident where id = v_pending) = v_asg.start_date - 1
     and v_audit_after = v_audit_before + 1
     and v_bp_after = v_bp_before
     and not exists (select 1 from public.accounting_invoice where resident_id = v_pending)
  then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_msg := v_msg || ' [11 real ' || v_r::text || ']'; end if;

  -- 12. same date again -> "already"
  v_r := public.correct_move_in_before_activation(v_pending, v_asg.start_date - 1, null, true);
  if not (v_r->>'ok')::boolean and v_r->>'error' like 'The move-in date is already%'
  then v_pass := v_pass + 1; else v_fail := v_fail + 1; v_msg := v_msg || ' [12 same ' || v_r::text || ']'; end if;

  raise exception 'PROOF (rolled back): % PASS, % FAIL.%', v_pass, v_fail, v_msg;
end
$proof$;
