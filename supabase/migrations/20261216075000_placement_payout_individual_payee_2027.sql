-- Placement Payouts: from 2027-01-01 the full placement payout goes to the one internal agent who ran the lead
-- (owner decision, Troy, 2026-12-15). Same amounts ($500 with no outside company, $300 with one), same hold
-- (move-in + 8 days). Through 2026-12-31 Mike Her and Jose Aranda still split every placement 50/50.
--
-- Keyed on the resident's MOVE-IN date. The payee is the lead's Senior Advisor (lead.assigned_agent, snapshotted
-- on the payout as assigned_agent_snapshot), and must be one of the three internal agents: Mike Her (owner draw),
-- Jose Aranda (1099 contractor, ACH) or Cortney Hunley (1099 contractor, ACH; Troy 2026-12-15). A 2027 placement
-- whose advisor is blank or anyone else is Needs review with no amount until the lead card is fixed and rechecked.
--
-- Changed: placement_payout_make_lines, placement_payout_ensure, placement_payout_recheck (live bodies, one added
-- rule each), placement_payee_mechanism / placement_payee_vendor_id (Cortney added), the line payee CHECK.
-- Added: placement_payout_individual_start(), placement_payout_individual_payee(), and a vendor row for Cortney
-- Hunley when none exists (name only, 1099 contractor, no tax ID / W-9: the usual "No W-9" warning shows).
-- Existing payouts and lines are not touched. record_placement_payout is not changed.

create or replace function public.placement_payout_individual_start()
returns date language sql immutable set search_path = public as $$ select date '2027-01-01' $$;

-- The single payee for a placement, or NULL: NULL before 2027 (split era) and NULL when the advisor is not one of
-- the three internal agents. Matching ignores case and surrounding spaces; the returned name is the canonical one.
create or replace function public.placement_payout_individual_payee(p_move_in date, p_agent text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case
           when p_move_in is null or p_move_in < public.placement_payout_individual_start() then null
           else (select n from unnest(array['Mike Her', 'Jose Aranda', 'Cortney Hunley']) n
                  where lower(n) = lower(btrim(coalesce(p_agent, ''))))
         end
$$;

-- True when a 2027 placement cannot be paid yet because its advisor is blank or not an internal agent.
create or replace function public.placement_payout_needs_agent(p_move_in date, p_agent text)
returns boolean
language sql
immutable
set search_path = public, pg_temp
as $$
  select p_move_in is not null
     and p_move_in >= public.placement_payout_individual_start()
     and public.placement_payout_individual_payee(p_move_in, p_agent) is null
$$;

alter table public.placement_payout_line drop constraint placement_payout_line_payee_check;
alter table public.placement_payout_line add constraint placement_payout_line_payee_check
  check (payee in ('Mike Her', 'Jose Aranda', 'Cortney Hunley'));

create or replace function public.placement_payee_mechanism(p_payee text)
returns text
language sql
immutable
set search_path = public, pg_temp
as $$
  select case p_payee when 'Jose Aranda' then 'contractor' when 'Mike Her' then 'owner_draw'
                      when 'Cortney Hunley' then 'contractor' end
$$;

-- Mike and Jose keep their fixed vendor ids. Cortney's vendor is found by name (the row is created below), so it
-- is STABLE now; record_placement_payout still refuses a vendor whose name does not match the payee.
create or replace function public.placement_payee_vendor_id(p_payee text)
returns uuid
language sql
stable
set search_path = public, pg_temp
as $$
  select case p_payee
           when 'Jose Aranda' then '583909e8-968d-487e-8ab8-cb2643890163'::uuid
           when 'Mike Her'    then 'c09acdda-5d4b-41c9-b225-ec7bcd7575ed'::uuid
           when 'Cortney Hunley' then (
             select v.id from public.vendor v
              where coalesce(v.is_active, true) and coalesce(v.active, true)
                and (lower(btrim(v.name)) = 'cortney hunley' or lower(btrim(coalesce(v.display_name, ''))) = 'cortney hunley')
              order by v.created_at limit 1)
         end
$$;

insert into public.vendor (name, display_name, is_1099, payee_type)
select 'Cortney Hunley', 'Cortney Hunley', true, '1099_contractor'
 where not exists (select 1 from public.vendor v
                    where lower(btrim(v.name)) = 'cortney hunley' or lower(btrim(coalesce(v.display_name, ''))) = 'cortney hunley');

create or replace function public.placement_payout_make_lines(p_payout_id uuid)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare p public.placement_payout%rowtype; v_payee text;
begin
  select * into p from public.placement_payout where id = p_payout_id;
  if not found or p.total_amount is null then return; end if;
  if p.move_in_date >= public.placement_payout_individual_start() then
    v_payee := public.placement_payout_individual_payee(p.move_in_date, p.assigned_agent_snapshot);
    if v_payee is null then return; end if;   -- ensure / recheck keep such a record in Needs review
    insert into public.placement_payout_line (payout_id, resident_id, payee, amount)
    values (p.id, p.resident_id, v_payee, p.total_amount)
    on conflict (payout_id, payee) do nothing;
    return;
  end if;
  insert into public.placement_payout_line (payout_id, resident_id, payee, amount)
  values (p.id, p.resident_id, 'Mike Her',   round(p.total_amount / 2, 2)),
         (p.id, p.resident_id, 'Jose Aranda', round(p.total_amount / 2, 2))
  on conflict (payout_id, payee) do nothing;
end $fn$;

create or replace function public.placement_payout_ensure(p_resident_id uuid, p_force boolean default false,
  p_dry_run boolean default false, p_today date default null)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  v_today date := coalesce(p_today, public.placement_payout_today());
  r public.resident%rowtype;
  l public.lead%rowtype;
  p public.placement_payout%rowtype;
  v_rule text; v_total numeric; v_company text; v_id uuid; v_status text; v_payee text;
begin
  select * into r from public.resident where id = p_resident_id;
  if not found or coalesce(r.is_soft_deleted, false) then
    return jsonb_build_object('action', 'none', 'why', 'no resident');
  end if;

  select x.* into l from public.lead x
   where x.id = r.source_lead_id or x.converted_resident_id = r.id
   order by (x.id = r.source_lead_id) desc, x.created_at
   limit 1;
  if not found then return jsonb_build_object('action', 'none', 'why', 'no lead'); end if;

  select * into p from public.placement_payout where lead_id = l.id;
  if found then
    if p_dry_run then return jsonb_build_object('action', 'exists', 'payout_id', p.id); end if;
    return public.placement_payout_evaluate(p.id, v_today);
  end if;

  if l.status is distinct from 'placed' then return jsonb_build_object('action', 'none', 'why', 'lead not placed'); end if;
  if r.move_in_date is null then return jsonb_build_object('action', 'none', 'why', 'no move-in date'); end if;
  if r.move_in_date < public.placement_payout_cutoff() then
    return jsonb_build_object('action', 'none', 'why', 'move-in before ' || public.placement_payout_cutoff());
  end if;
  if not p_force and r.created_at < public.placement_payout_go_live() then
    return jsonb_build_object('action', 'none', 'why', 'resident created before go-live; needs the approved backfill');
  end if;

  v_rule  := public.placement_payout_rule(l.source, l.using_agent);
  v_total := public.placement_payout_rule_total(v_rule);
  v_company := case when v_rule = 'outside_fee' then
      case when l.source = 'other' then coalesce(nullif(btrim(l.source_other), ''), 'Other') else l.source end end;
  -- 2027 on: no amount until the lead names the internal agent who ran it.
  if v_rule <> 'needs_review' and public.placement_payout_needs_agent(r.move_in_date, l.assigned_agent) then
    v_rule := 'needs_review'; v_total := null; v_company := null;
  end if;
  v_status := case when v_rule = 'needs_review' then 'needs_review' else 'active' end;
  v_payee := public.placement_payout_individual_payee(r.move_in_date, l.assigned_agent);

  if p_dry_run then
    return jsonb_build_object('action', 'would_create', 'lead_id', l.id, 'resident_id', r.id,
      'resident_name', btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')),
      'move_in_date', r.move_in_date, 'ready_date', r.move_in_date + public.placement_payout_hold_days(),
      'status', v_status, 'amount_rule', v_rule, 'total_amount', v_total,
      'each', case when v_total is null then null when v_payee is not null then v_total else round(v_total / 2, 2) end,
      'payee', v_payee,
      'source', l.source, 'source_other', l.source_other, 'using_agent', l.using_agent,
      'assigned_agent', l.assigned_agent, 'outside_company', v_company);
  end if;

  insert into public.placement_payout (
    lead_id, resident_id, move_in_date, status, source_snapshot, source_other_snapshot, using_agent_snapshot,
    agent_payment_type_snapshot, agent_payment_amount_snapshot, assigned_agent_snapshot,
    outside_company_name, amount_rule, total_amount)
  values (l.id, r.id, r.move_in_date, v_status, l.source, l.source_other, l.using_agent,
          l.agent_payment_type, l.agent_payment_amount, l.assigned_agent,
          v_company, v_rule, v_total)
  returning id into v_id;

  perform public.placement_payout_make_lines(v_id);
  perform public.placement_company_item_make(v_id);
  perform public.placement_payout_evaluate(v_id, v_today);
  return jsonb_build_object('action', 'created', 'payout_id', v_id, 'status', v_status, 'amount_rule', v_rule);
end $fn$;

create or replace function public.placement_payout_recheck(p_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare
  p public.placement_payout%rowtype;
  l public.lead%rowtype;
  v_rule text; v_total numeric; v_company text;
begin
  if not public.can_run_payout() then
    raise exception 'placement_payout_recheck: payout access required' using errcode = '42501';
  end if;
  select * into p from public.placement_payout where id = p_id for update;
  if not found then raise exception 'placement_payout_recheck: record not found' using errcode = '22023'; end if;
  if p.status <> 'needs_review' then
    raise exception 'placement_payout_recheck: only a Needs review record can be rechecked (this one is %)', p.status using errcode = '22023';
  end if;
  if public.placement_payout_has_payment(p.id) then
    raise exception 'placement_payout_recheck: a payment is recorded for this placement, so its amount can''t be re-read.' using errcode = '22023';
  end if;
  select * into l from public.lead where id = p.lead_id;
  if not found then raise exception 'placement_payout_recheck: the lead no longer exists' using errcode = '22023'; end if;

  v_rule  := public.placement_payout_rule(l.source, l.using_agent);
  v_total := public.placement_payout_rule_total(v_rule);
  v_company := case when v_rule = 'outside_fee' then
      case when l.source = 'other' then coalesce(nullif(btrim(l.source_other), ''), 'Other') else l.source end end;
  if v_rule <> 'needs_review' and public.placement_payout_needs_agent(p.move_in_date, l.assigned_agent) then
    v_rule := 'needs_review'; v_total := null; v_company := null;
  end if;

  update public.placement_payout
     set source_snapshot = l.source, source_other_snapshot = l.source_other, using_agent_snapshot = l.using_agent,
         agent_payment_type_snapshot = l.agent_payment_type, agent_payment_amount_snapshot = l.agent_payment_amount,
         assigned_agent_snapshot = l.assigned_agent, outside_company_name = v_company,
         amount_rule = v_rule, total_amount = v_total,
         status = case when v_rule = 'needs_review' then 'needs_review' else 'active' end,
         rechecked_at = now(), rechecked_by = public.effective_actor_uuid(), updated_at = now()
   where id = p.id;

  if v_rule <> 'needs_review' then
    perform public.placement_payout_make_lines(p.id);
    perform public.placement_company_item_make(p.id);
  end if;
  return jsonb_build_object('id', p.id, 'amount_rule', v_rule, 'total_amount', v_total,
                            'status', case when v_rule = 'needs_review' then 'needs_review' else 'active' end);
end $fn$;

-- A move-in date corrected across 2027-01-01 changes who is owed (split pair vs one advisor). The evaluate step
-- copies the resident's new move-in onto the payout but never re-makes lines, so do it here: while NO line of the
-- record has a recorded payment, drop the unpaid lines and make them again under the new rule. A 2027 record whose
-- advisor is blank or unknown goes to Needs review (as recheck does). If any line is already paid nothing is changed.
create or replace function public.tg_placement_payout_era_change()
returns trigger
language plpgsql
security definer
set search_path = public, pg_temp
as $fn$
declare v_old_era boolean; v_new_era boolean;
begin
  v_old_era := coalesce(old.move_in_date >= public.placement_payout_individual_start(), false);
  v_new_era := coalesce(new.move_in_date >= public.placement_payout_individual_start(), false);
  if v_old_era = v_new_era or new.total_amount is null or new.status <> 'active' then return null; end if;
  if exists (select 1 from public.placement_payout_line x where x.payout_id = new.id
              and (x.check_register_id is not null or x.contractor_payment_id is not null)) then
    raise warning 'placement payout %: move-in crossed 2027-01-01 but a line is already paid; lines left as they are', new.id;
    return null;
  end if;
  delete from public.placement_payout_line where payout_id = new.id;
  if v_new_era and public.placement_payout_individual_payee(new.move_in_date, new.assigned_agent_snapshot) is null then
    update public.placement_payout
       set amount_rule = 'needs_review', total_amount = null, outside_company_name = null,
           status = 'needs_review', updated_at = now()
     where id = new.id;
  else
    perform public.placement_payout_make_lines(new.id);
  end if;
  return null;
end $fn$;

drop trigger if exists trg_placement_payout_era_change on public.placement_payout;
create trigger trg_placement_payout_era_change
  after update of move_in_date on public.placement_payout
  for each row execute function public.tg_placement_payout_era_change();

revoke all on function public.tg_placement_payout_era_change() from public, anon, authenticated;

revoke all on function public.placement_payout_individual_start() from public, anon;
revoke all on function public.placement_payout_individual_payee(date, text) from public, anon;
revoke all on function public.placement_payout_needs_agent(date, text) from public, anon;
revoke all on function public.placement_payout_make_lines(uuid) from public, anon, authenticated;
revoke all on function public.placement_payout_ensure(uuid, boolean, boolean, date) from public, anon, authenticated;
revoke all on function public.placement_payout_recheck(uuid) from public, anon;
grant execute on function public.placement_payout_recheck(uuid) to authenticated;

notify pgrst, 'reload schema';
