-- Fix for 20261229155200: the "by agent" table read the placement list (a CTE) from an earlier statement,
-- so every call failed with 42P01 "relation pl does not exist" on live. It now counts the placement rows the
-- function already built. Nothing else in the function changes. Read-only; writes nothing.
create or replace function public.placement_report_summary(p_from date, p_to date)
returns jsonb
language plpgsql
stable
security definer
set search_path = public, pg_temp
as $$
declare
  v_money boolean;
  v_rows jsonb;
  v_agents jsonb;
  v_outside jsonb;
begin
  if not public.can_view_placement_reports() then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if p_from is null or p_to is null or p_from > p_to then
    raise exception 'choose a start date on or before the end date' using errcode = '22023';
  end if;
  v_money := coalesce(public.can_run_payout(), false);

  with pl as (
    select l.id as lead_id,
           trim(coalesce(l.first_name, '') || ' ' || coalesce(l.last_name, '')) as name,
           l.source,
           coalesce(
             (select min(a.start_date) from public.assignment a where a.resident_id = l.converted_resident_id),
             l.expected_move_in_date,
             (l.converted_at at time zone 'America/Los_Angeles')::date,
             (l.stage_entered_at at time zone 'America/Los_Angeles')::date) as move_in,
           p.id as payout_id,
           coalesce(nullif(trim(l.assigned_agent), ''), nullif(trim(p.assigned_agent_snapshot), ''), 'Not assigned') as agent,
           p.outside_company_name
      from public.lead l
      left join public.placement_payout p on p.lead_id = l.id and p.status <> 'cancelled'
     where l.status = 'placed'
  ), win as (
    select * from pl where move_in between p_from and p_to
  ), money as (
    select w.lead_id,
           (select sum(f.fee_amount) from public.placement_fee_item f where f.payout_id = w.payout_id and f.state in ('owed', 'paid')) as fee_earned,
           (select sum(f.fee_amount) from public.placement_fee_item f where f.payout_id = w.payout_id and f.state = 'paid') as fee_collected,
           (select count(*) from public.placement_fee_item f where f.payout_id = w.payout_id and f.state in ('waiting_for_rate', 'needs_terms', 'needs_review')) as fee_unpriced,
           (select sum(x.amount) from public.placement_payout_line x where x.payout_id = w.payout_id) as agent_owed,
           (select sum(x.amount) from public.placement_payout_line x where x.payout_id = w.payout_id
               and (x.check_register_id is not null or x.contractor_payment_id is not null)) as agent_paid,
           (select sum(c.amount) from public.placement_company_item c where c.payout_id = w.payout_id) as company_owed,
           (select sum(c.amount) from public.placement_company_item c where c.payout_id = w.payout_id and c.state = 'paid') as company_paid,
           (select count(*) from public.placement_company_item c where c.payout_id = w.payout_id and c.amount is null) as company_unpriced,
           (w.payout_id is not null and not exists (select 1 from public.placement_payout_line x where x.payout_id = w.payout_id)) as agent_unpriced
      from win w
  )
  select coalesce(jsonb_agg(jsonb_build_object(
           'lead_id', w.lead_id, 'name', w.name, 'agent', w.agent, 'source', w.source, 'move_in', w.move_in,
           'outside_company', w.outside_company_name,
           'has_payout_record', w.payout_id is not null,
           'fee_earned', case when v_money then coalesce(m.fee_earned, 0) end,
           'fee_collected', case when v_money then coalesce(m.fee_collected, 0) end,
           'fee_not_priced', case when v_money then m.fee_unpriced > 0 end,
           'agent_owed', case when v_money then coalesce(m.agent_owed, 0) end,
           'agent_paid', case when v_money then coalesce(m.agent_paid, 0) end,
           'agent_not_priced', case when v_money then m.agent_unpriced end,
           'company_owed', case when v_money then coalesce(m.company_owed, 0) end,
           'company_paid', case when v_money then coalesce(m.company_paid, 0) end,
           'company_not_priced', case when v_money then m.company_unpriced > 0 end)
           order by w.move_in, w.name), '[]'::jsonb)
    into v_rows
    from win w join money m on m.lead_id = w.lead_id;

  select coalesce(jsonb_agg(jsonb_build_object('agent', a.agent, 'placements', a.placements, 'lost', a.lost)
           order by a.placements desc, a.agent), '[]'::jsonb)
    into v_agents
    from (
      select agent, sum(placements)::int as placements, sum(lost)::int as lost
        from (
          select r->>'agent' as agent, 1 as placements, 0 as lost
            from jsonb_array_elements(v_rows) r
          union all
          select coalesce(nullif(trim(l.assigned_agent), ''), 'Not assigned'), 0, 1
            from public.lead l
           where l.status = 'closed_lost'
             and (coalesce(l.stage_entered_at, l.updated_at) at time zone 'America/Los_Angeles')::date between p_from and p_to
        ) u
       group by agent
    ) a;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', o.id, 'resident_name', o.resident_name, 'move_in', o.move_in_date, 'status', o.status,
           'agent', coalesce(nullif(trim(o.lead_agent_snapshot), ''), 'Not assigned'),
           'fee', case when v_money then o.fee_amount end,
           'collected', case when v_money then coalesce((select sum(b.amount_paid) from public.outside_placement_bill b
                                                         where b.placement_id = o.id and b.status <> 'void'), 0) end)
           order by o.move_in_date), '[]'::jsonb)
    into v_outside
    from public.outside_placement o
   where o.status <> 'cancelled' and o.move_in_date between p_from and p_to;

  return jsonb_build_object('from', p_from, 'to', p_to, 'money_visible', v_money,
                            'placements', v_rows, 'agents', v_agents, 'outside_placements', v_outside);
end $$;

revoke all on function public.placement_report_summary(date, date) from public;
revoke all on function public.placement_report_summary(date, date) from anon;
grant execute on function public.placement_report_summary(date, date) to authenticated;
