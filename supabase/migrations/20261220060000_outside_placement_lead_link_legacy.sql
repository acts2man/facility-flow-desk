-- Outside placements: place a lead from its lead card, and legacy partnerships (2026-12-20).
--
-- Leadership asked for two changes to Outside Placements (Placement > Outside Placements, migration 20261219170500):
--
-- 1. A lead on the placement pipeline can be placed at an outside facility from its lead card. outside_placement
--    already had a lead_id column; now the create function checks it (the lead exists, is not Closed - Lost, is not
--    already a resident of ours, and is not already placed outside), keeps the lead's Senior Advisor on the placement
--    (lead_agent_snapshot), moves the lead to Placed and writes one lead_event. One live outside placement per lead
--    (unique index). Cancelling the outside placement leaves the lead as it is; staff move it by hand if needed.
--    NO agent payout is created for an outside placement: the payout rule is waiting on a decision by the owners.
--    The snapshot is there so that rule can be added later without losing who ran the lead.
--
-- 2. A partner can be marked a "legacy partnership" (an old arrangement with no contract on file). A legacy
--    partner can take placements without a signed contract. Only accounting, the office manager or executives can
--    turn it on or off (can_manage_outside_placement_money()), and a reason is required; both are logged.
--
-- Also: the Placement Payouts page lists "placed leads with no resident". A lead placed at an outside facility is
-- not missing a resident, so placement_payout_overview_at() leaves it out. That function is otherwise the live
-- body (md5 of prosrc ae8ad90c26af6e8bfb353a4632efd27e on 2026-12-20) with one added condition in two places.
--
-- Touches no resident billing, invoice or payment table.

-- ── 1. columns ─────────────────────────────────────────────────────────────────────────────────────────────────
alter table public.outside_placement_partner
  add column if not exists legacy_agreement boolean not null default false,
  add column if not exists legacy_note text,
  add column if not exists legacy_set_by uuid,
  add column if not exists legacy_set_at timestamptz;

alter table public.outside_placement
  add column if not exists lead_agent_snapshot text;

do $$
begin
  if not exists (select 1 from pg_constraint where conname = 'outside_placement_lead_fk') then
    alter table public.outside_placement
      add constraint outside_placement_lead_fk foreign key (lead_id) references public.lead(id) on delete set null;
  end if;
end $$;

create unique index if not exists uq_outside_placement_lead
  on public.outside_placement (lead_id) where lead_id is not null and status <> 'cancelled';

-- ── 2. legacy partnership switch ─────────────────────────────────────────────────────────────────────────────────
create or replace function public.outside_placement_partner_set_legacy(p_partner uuid, p_on boolean, p_note text)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_note text := nullif(btrim(p_note), '');
  v_actor uuid := public.effective_actor_uuid(auth.uid());
  pr record;
begin
  if auth.uid() is null or not public.can_manage_outside_placement_money() then
    raise exception 'Only accounting, the office manager or executives can mark a legacy partnership.'
      using errcode = '42501';
  end if;
  if p_on is null then
    raise exception 'Say whether the partnership is legacy.' using errcode = '22023';
  end if;
  select * into pr from public.outside_placement_partner where id = p_partner for update;
  if not found then
    raise exception 'That placement partner no longer exists.' using errcode = 'P0002';
  end if;
  if p_on and (v_note is null or length(v_note) < 5) then
    raise exception 'Say briefly why there is no contract on file (for example: old arrangement, terms unknown).'
      using errcode = '22023';
  end if;
  if v_note is not null and length(v_note) > 500 then
    raise exception 'Keep the reason under 500 characters.' using errcode = '22023';
  end if;
  update public.outside_placement_partner
     set legacy_agreement = p_on,
         legacy_note = case when p_on then v_note else legacy_note end,
         legacy_set_by = v_actor, legacy_set_at = now(),
         updated_by = v_actor, updated_at = now()
   where id = p_partner;
  perform public.outside_placement_log('partner', p_partner, null, p_partner,
    case when p_on then 'legacy_on' else 'legacy_off' end,
    jsonb_build_object('note', v_note, 'was', pr.legacy_agreement));
  return jsonb_build_object('id', p_partner, 'legacy_agreement', p_on);
end;
$$;
revoke all on function public.outside_placement_partner_set_legacy(uuid, boolean, text) from public, anon;
grant execute on function public.outside_placement_partner_set_legacy(uuid, boolean, text) to authenticated, service_role;

-- ── 3. create: legacy partners, and placing a lead ──────────────────────────────────────────────────────────────
create or replace function public.outside_placement_create(p jsonb, p_dry_run boolean default true)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_partner uuid := nullif(p ->> 'partner_id', '')::uuid;
  v_name text := public.outside_placement_txt(p, 'resident_name');
  v_move date := nullif(p ->> 'move_in_date', '')::date;
  v_rate numeric(12,2) := nullif(p ->> 'monthly_rate', '')::numeric;
  v_fee numeric(12,2) := coalesce(nullif(p ->> 'fee_amount', '')::numeric, nullif(p ->> 'monthly_rate', '')::numeric);
  v_plan text := public.outside_placement_txt(p, 'fee_plan');
  v_doc text := public.outside_placement_txt(p, 'agreement_document_path');
  v_signed date := nullif(p ->> 'agreement_signed_on', '')::date;
  v_lead uuid := nullif(p ->> 'lead_id', '')::uuid;
  v_today date := public.outside_placement_today();
  v_id uuid;
  v_actor uuid := public.effective_actor_uuid(auth.uid());
  pr record;
  v_preview jsonb;
  v_running numeric(12,2) := 0;
  ld record;
  v_agent text;
  v_role text;
begin
  if auth.uid() is null or not public.can_view_outside_placements() then
    raise exception 'Only placement, accounting, the office manager or executives can add a placement.'
      using errcode = '42501';
  end if;
  select * into pr from public.outside_placement_partner where id = v_partner;
  if not found then
    raise exception 'Pick the placement partner first.' using errcode = '22023';
  end if;
  if pr.contract_status <> 'signed' and not pr.legacy_agreement then
    raise exception '% has no signed placement contract on file yet. Upload the signed contract first, or mark it a legacy partnership.', pr.name
      using errcode = '22023';
  end if;
  if not pr.is_active then
    raise exception '% is marked inactive.', pr.name using errcode = '22023';
  end if;
  if v_name is null then raise exception 'Enter the resident''s full name.' using errcode = '22023'; end if;
  if v_move is null then raise exception 'Enter the move-in date.' using errcode = '22023'; end if;
  if v_move > v_today + 60 or v_move < v_today - 730 then
    raise exception 'Check the move-in date.' using errcode = '22023';
  end if;
  if v_rate is null or v_rate <= 0 then raise exception 'Enter the monthly rate at move-in.' using errcode = '22023'; end if;
  if v_fee is null or v_fee <= 0 then raise exception 'Enter the placement fee.' using errcode = '22023'; end if;
  if v_fee <> v_rate and not public.can_manage_outside_placement_money() then
    raise exception 'Only accounting, the office manager or executives can set a fee other than 100%% of the monthly rate.'
      using errcode = '42501';
  end if;
  if v_plan is null or not exists (select 1 from public.outside_placement_plan_schedule(v_plan)) then
    raise exception 'Choose how the fee is paid.' using errcode = '22023';
  end if;
  if v_signed is not null and v_signed > v_today then
    raise exception 'The agreement date cannot be in the future.' using errcode = '22023';
  end if;
  if v_doc is not null and v_doc !~ ('^' || v_partner::text || '/agreement/[0-9a-f-]{36}\.(pdf|png|jpg|jpeg|webp)$') then
    raise exception 'The agreement file is not stored under this partner.' using errcode = '22023';
  end if;
  -- From a lead card: the lead must exist, be open or placed, not already a resident of ours, and not already
  -- placed at an outside facility. Its Senior Advisor is kept on the placement (for a later agent payout rule).
  if v_lead is not null then
    select l.* into ld from public.lead l where l.id = v_lead for update;
    if not found then
      raise exception 'That lead no longer exists.' using errcode = '22023';
    end if;
    if ld.converted_resident_id is not null
       or exists (select 1 from public.resident r where r.source_lead_id = v_lead and not coalesce(r.is_soft_deleted, false)) then
      raise exception 'This lead was already converted to a resident in one of our homes.' using errcode = '22023';
    end if;
    if ld.status = 'closed_lost' then
      raise exception 'This lead is Closed - Lost. Reopen it before placing it.' using errcode = '22023';
    end if;
    if exists (select 1 from public.outside_placement where lead_id = v_lead and status <> 'cancelled') then
      raise exception 'This lead is already placed at an outside facility.' using errcode = '23505';
    end if;
    v_agent := nullif(btrim(ld.assigned_agent), '');
  end if;
  if exists (select 1 from public.outside_placement
              where partner_id = v_partner and lower(btrim(resident_name)) = lower(v_name)
                and move_in_date = v_move and status <> 'cancelled') then
    raise exception 'This placement is already recorded (same resident, partner and move-in date).' using errcode = '23505';
  end if;

  select jsonb_agg(jsonb_build_object(
           'installment_no', x.installment_no, 'pct', x.pct, 'amount', x.amt,
           'due_date', v_move + x.due_day, 'late_after', v_move + x.late_day) order by x.installment_no)
    into v_preview
    from (
      select s.*, case when s.installment_no = max(s.installment_no) over ()
                       then v_fee - coalesce(sum(round(v_fee * s.pct / 100, 2)) over (order by s.installment_no
                                                  rows between unbounded preceding and 1 preceding), 0)
                       else round(v_fee * s.pct / 100, 2) end as amt
        from public.outside_placement_plan_schedule(v_plan) s
    ) x;

  if p_dry_run then
    return jsonb_build_object('dry_run', true, 'bills', v_preview, 'fee_amount', v_fee, 'lead_agent', v_agent);
  end if;

  insert into public.outside_placement (partner_id, resident_name, move_in_date, monthly_rate, fee_amount, fee_plan,
                                        agreement_document_path, agreement_signed_on, agreement_reference, lead_id,
                                        lead_agent_snapshot, notes, created_by, updated_by)
  values (v_partner, v_name, v_move, v_rate, v_fee, v_plan, v_doc, v_signed,
          public.outside_placement_txt(p, 'agreement_reference'), v_lead, v_agent, public.outside_placement_txt(p, 'notes'),
          v_actor, v_actor)
  returning id into v_id;
  perform public.outside_placement_make_bills(v_id);
  perform public.outside_placement_log('placement', v_id, v_id, v_partner, 'created',
    jsonb_build_object('fee_amount', v_fee, 'fee_plan', v_plan, 'move_in_date', v_move, 'monthly_rate', v_rate,
                       'lead_id', v_lead, 'lead_agent', v_agent, 'legacy_partner', pr.contract_status <> 'signed'));

  -- Move the lead to Placed (the same writes the pipeline makes) and note where it went. The lead's follow-up tasks
  -- close by their own trigger; the in-house payout trigger finds no resident and does nothing.
  if v_lead is not null then
    select public.normalize_role(fa.assigned_role) into v_role
      from public.user_profile up join public.functional_assignment fa on lower(fa.user_email) = lower(up.email)
     where up.id = auth.uid() order by fa.assigned_role limit 1;
    if ld.status is distinct from 'placed' then
      update public.lead
         set status = 'placed', stage_entered_at = now(), last_activity_at = now(), snooze_until = null
       where id = v_lead;
      insert into public.lead_event (lead_id, event_type, from_stage, to_stage, detail, severity, actor_user_id, actor_role, occurred_at)
      values (v_lead, 'stage_change', ld.status, 'placed',
              'Placed at an outside facility: ' || pr.name || ' (Outside Placements)', 'info', v_actor::text, v_role, now());
    else
      update public.lead set last_activity_at = now() where id = v_lead;
    end if;
  end if;
  return jsonb_build_object('dry_run', false, 'id', v_id, 'bills', v_preview, 'fee_amount', v_fee);
end;
$$;
revoke all on function public.outside_placement_create(jsonb, boolean) from public, anon;
grant execute on function public.outside_placement_create(jsonb, boolean) to authenticated, service_role;
-- ── 4. the lead card's read: the lead's details to prefill, and its live outside placement (if any) ─────────────
create or replace function public.outside_placement_for_lead(p_lead uuid)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  ld record;
  v_place jsonb;
begin
  if auth.uid() is null or not public.can_view_outside_placements() then
    raise exception 'Only placement, accounting, the office manager or executives can open Outside Placements.'
      using errcode = '42501';
  end if;
  select l.id, l.first_name, l.last_name, l.status, l.assigned_agent, l.expected_move_in_date, l.converted_resident_id
    into ld from public.lead l where l.id = p_lead;
  if not found then
    return jsonb_build_object('lead', null, 'placement', null);
  end if;
  select jsonb_build_object('id', op.id, 'partner_id', op.partner_id, 'partner_name', pt.name, 'status', op.status,
                            'move_in_date', op.move_in_date, 'fee_amount', op.fee_amount, 'fee_plan', op.fee_plan,
                            'lead_agent_snapshot', op.lead_agent_snapshot)
    into v_place
    from public.outside_placement op join public.outside_placement_partner pt on pt.id = op.partner_id
   where op.lead_id = p_lead and op.status <> 'cancelled'
   limit 1;
  return jsonb_build_object(
    'lead', jsonb_build_object('id', ld.id,
                               'name', btrim(coalesce(ld.first_name, '') || ' ' || coalesce(ld.last_name, '')),
                               'status', ld.status, 'assigned_agent', ld.assigned_agent,
                               'expected_move_in_date', ld.expected_move_in_date,
                               'converted', ld.converted_resident_id is not null),
    'placement', v_place);
end;
$$;
revoke all on function public.outside_placement_for_lead(uuid) from public, anon;
grant execute on function public.outside_placement_for_lead(uuid) to authenticated, service_role;

-- ── 5. Placement Payouts: an outside-placed lead is not "placed with no resident" ───────────────────────────────
create or replace function public.placement_payout_overview_at(p_today date)
returns jsonb language plpgsql security definer set search_path = public, pg_temp as $fn$
declare
  v_today date := coalesce(p_today, public.placement_payout_today());
  v_hold int := public.placement_payout_hold_days();
  v_sync jsonb;
  v_payouts jsonb; v_company jsonb; v_fee jsonb; v_terms jsonb; v_nolink jsonb;
  v_nolink_all int; v_nolink_recent int;
begin
  v_sync := public.placement_payout_sync(v_today);

  select coalesce(jsonb_agg(q.x order by q.sort_ready, q.resident_name), '[]'::jsonb) into v_payouts from (
    select p.move_in_date as sort_ready,
           btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')) as resident_name,
           jsonb_build_object(
             'id', p.id, 'lead_id', p.lead_id, 'resident_id', p.resident_id,
             'resident_name', btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')),
             'status', p.status, 'move_in_date', p.move_in_date,
             'ready_date', p.move_in_date + v_hold,
             'phase', case when p.move_in_date is null then null
                           when v_today < p.move_in_date + v_hold then 'held' else 'ready' end,
             'days_until_ready', case when p.move_in_date is null then null else (p.move_in_date + v_hold) - v_today end,
             'amount_rule', p.amount_rule, 'total_amount', p.total_amount,
             'source', p.source_snapshot, 'source_other', p.source_other_snapshot,
             'using_agent', p.using_agent_snapshot, 'outside_company', p.outside_company_name,
             'assigned_agent', p.assigned_agent_snapshot,
             'flag_reason', p.flag_reason, 'flag_leave_date', p.flag_leave_date,
             'leave_date_missing', p.leave_date_missing, 'flagged_at', p.flagged_at,
             'resident_status', r.status, 'resident_discharge_date', r.discharge_date,
             'decided_at', p.decided_at, 'decision_note', p.decision_note,
             'rechecked_at', p.rechecked_at,
             'lines', coalesce((select jsonb_agg(jsonb_build_object('payee', l.payee, 'amount', l.amount) order by l.payee)
                                  from public.placement_payout_line l where l.payout_id = p.id), '[]'::jsonb)
           ) as x
      from public.placement_payout p
      left join public.resident r on r.id = p.resident_id
  ) q;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', i.id, 'payout_id', i.payout_id, 'resident_id', i.resident_id,
           'resident_name', btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')),
           'company_name', i.company_name, 'state', i.state, 'amount', i.amount,
           'lead_fee_type', i.lead_fee_type, 'lead_fee_amount', i.lead_fee_amount,
           'state_changed_at', i.state_changed_at,
           'days_in_state', greatest(0, v_today - (i.state_changed_at at time zone 'America/Los_Angeles')::date),
           'paid_on', i.paid_on, 'note', i.note,
           'terms_basis', t.amount_basis,
           'terms_amount', case when t.amount_basis = 'fixed' then t.default_amount end,
           'terms_conflict', (i.lead_fee_type = 'other' and i.lead_fee_amount is not null
                              and t.amount_basis = 'fixed' and t.default_amount is not null
                              and t.default_amount <> i.lead_fee_amount),
           'payout_status', p.status, 'flag_reason', p.flag_reason, 'move_in_date', p.move_in_date)
         order by i.state_changed_at), '[]'::jsonb) into v_company
    from public.placement_company_item i
    join public.placement_payout p on p.id = i.payout_id
    left join public.resident r on r.id = i.resident_id
    left join public.placement_company_terms t on t.company_key = lower(btrim(i.company_name))
   where p.status <> 'cancelled';

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', fi.id, 'payout_id', fi.payout_id, 'resident_id', fi.resident_id,
           'resident_name', btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')),
           'facility_name', fi.facility_name, 'home_number', fi.home_number, 'facility_type', fi.facility_type,
           'payer_llc_id', fi.payer_llc_id, 'payee_llc_id', fi.payee_llc_id,
           'payer_llc_name', (select name from public.llc where llc_id = fi.payer_llc_id),
           'payee_llc_name', (select name from public.llc where llc_id = fi.payee_llc_id),
           'state', fi.state, 'state_reason', fi.state_reason, 'rate_total', fi.rate_total, 'fee_amount', fi.fee_amount,
           'breakdown', fi.breakdown, 'stamped_at', fi.stamped_at, 'repriced_at', fi.repriced_at,
           'state_changed_at', fi.state_changed_at,
           'days_in_state', greatest(0, v_today - (fi.state_changed_at at time zone 'America/Los_Angeles')::date),
           'paid_on', fi.paid_on, 'note', fi.note,
           'payout_status', p.status, 'move_in_date', p.move_in_date)
         order by fi.state_changed_at), '[]'::jsonb) into v_fee
    from public.placement_fee_item fi
    join public.placement_payout p on p.id = fi.payout_id
    left join public.resident r on r.id = fi.resident_id
   where p.status <> 'cancelled';

  -- Records that have no home yet (so no fee row): shown, never hidden.
  select coalesce(jsonb_agg(jsonb_build_object(
           'payout_id', p.id, 'resident_id', p.resident_id,
           'resident_name', btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')),
           'move_in_date', p.move_in_date) order by p.move_in_date), '[]'::jsonb) into v_nolink
    from public.placement_payout p
    left join public.resident r on r.id = p.resident_id
   where p.status <> 'cancelled' and not exists (select 1 from public.placement_fee_item fi where fi.payout_id = p.id);

  select coalesce(jsonb_agg(jsonb_build_object(
           'company_name', t.company_name, 'amount_basis', t.amount_basis, 'default_amount', t.default_amount,
           'terms_note', t.terms_note, 'due_note', t.due_note, 'contact', t.contact, 'updated_at', t.updated_at)
         order by t.company_name), '[]'::jsonb) into v_terms
    from public.placement_company_terms t;

  -- "Placed leads with no resident or no move-in date" (read-only; nothing invisible).
  with gaps as (
    select l.id, btrim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')) as lead_name,
           coalesce(l.stage_entered_at, l.updated_at) as placed_at,
           case when not exists (select 1 from public.resident r
                                  where (r.id = l.converted_resident_id or r.source_lead_id = l.id)
                                    and not coalesce(r.is_soft_deleted, false))
                then 'no resident' else 'no move-in date' end as why
      from public.lead l
     where l.status = 'placed'
       -- A lead placed at an OUTSIDE facility is not missing a resident (added 2026-12-20).
       and not exists (select 1 from public.outside_placement op where op.lead_id = l.id and op.status <> 'cancelled')
       and not exists (select 1 from public.resident r
                        where (r.id = l.converted_resident_id or r.source_lead_id = l.id)
                          and not coalesce(r.is_soft_deleted, false) and r.move_in_date is not null)
  )
  select count(*)::int,
         count(*) filter (where (placed_at at time zone 'America/Los_Angeles')::date >= public.placement_payout_cutoff())::int
    into v_nolink_all, v_nolink_recent
    from gaps;

  return jsonb_build_object(
    'today', v_today, 'hold_days', v_hold, 'cutoff', public.placement_payout_cutoff(),
    'sync', v_sync,
    'payouts', v_payouts, 'company_items', v_company, 'fee_items', v_fee,
    'fee_waiting_for_home', v_nolink, 'company_terms', v_terms,
    'placed_without_resident_or_move_in', jsonb_build_object('all', v_nolink_all, 'since_cutoff', v_nolink_recent,
      'leads', coalesce((
        select jsonb_agg(g order by g.placed_at desc) from (
          select l.id as lead_id, btrim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')) as lead_name,
                 coalesce(l.stage_entered_at, l.updated_at) as placed_at,
                 case when not exists (select 1 from public.resident r
                                        where (r.id = l.converted_resident_id or r.source_lead_id = l.id)
                                          and not coalesce(r.is_soft_deleted, false))
                      then 'no resident' else 'no move-in date' end as why
            from public.lead l
           where l.status = 'placed'
             and not exists (select 1 from public.outside_placement op where op.lead_id = l.id and op.status <> 'cancelled')
             and not exists (select 1 from public.resident r
                              where (r.id = l.converted_resident_id or r.source_lead_id = l.id)
                                and not coalesce(r.is_soft_deleted, false) and r.move_in_date is not null)
           order by coalesce(l.stage_entered_at, l.updated_at) desc
           limit 25) g), '[]'::jsonb))
  );
end $fn$;
revoke all on function public.placement_payout_overview_at(date) from public, anon, authenticated;

-- ── Guard: a lead placed at an outside facility is never converted to a resident here ─────────────────────────────
-- Converting it would create a resident and, through the in-house payout trigger, an agent payout for a placement that
-- is not ours. Refused in the database for every route (the Convert dialog inserts a resident with source_lead_id; the
-- returning-resident route sets lead.converted_resident_id). The lead row is locked first, so this waits for an
-- outside placement being created on the same lead at the same moment, and then sees it.
create or replace function public.outside_placement_block_conversion()
returns trigger language plpgsql security definer set search_path = public, pg_temp as $$
declare v_lead uuid;
begin
  if tg_table_name = 'resident' then
    v_lead := new.source_lead_id;
  else
    if new.converted_resident_id is null or new.converted_resident_id is not distinct from old.converted_resident_id then
      return new;
    end if;
    v_lead := new.id;
  end if;
  if v_lead is null then return new; end if;
  if tg_table_name = 'resident' then
    perform 1 from public.lead where id = v_lead for update;
  end if;
  if exists (select 1 from public.outside_placement op where op.lead_id = v_lead and op.status <> 'cancelled') then
    raise exception 'This lead was placed at an outside facility (Outside Placements), so it cannot be converted to a resident. Cancel the outside placement first if this is wrong.'
      using errcode = '23514', hint = 'outside_placement';
  end if;
  return new;
end;
$$;
revoke all on function public.outside_placement_block_conversion() from public, anon;

drop trigger if exists trg_outside_placement_block_resident on public.resident;
create trigger trg_outside_placement_block_resident
  before insert on public.resident
  for each row when (new.source_lead_id is not null)
  execute function public.outside_placement_block_conversion();

drop trigger if exists trg_outside_placement_block_lead_convert on public.lead;
create trigger trg_outside_placement_block_lead_convert
  before update of converted_resident_id on public.lead
  for each row execute function public.outside_placement_block_conversion();

-- ── Which leads are placed outside (ids only), for the pipeline and the lead page ────────────────────────────────
create or replace function public.outside_placement_lead_ids()
returns table (lead_id uuid) language plpgsql stable security definer set search_path = public, pg_temp as $$
begin
  if not (public.can_access_pipeline() or public.can_view_outside_placements()) then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  return query select op.lead_id from public.outside_placement op
                where op.lead_id is not null and op.status <> 'cancelled';
end;
$$;
revoke all on function public.outside_placement_lead_ids() from public, anon;
grant execute on function public.outside_placement_lead_ids() to authenticated, service_role;
