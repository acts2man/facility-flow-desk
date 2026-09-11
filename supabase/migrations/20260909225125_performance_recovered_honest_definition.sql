-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
insert into app_config (key, value)
values ('collections_attribution_days','21')
on conflict (key) do update set value = excluded.value;

create or replace function get_collections_performance(
  p_start date, p_end date, p_llc text default null
)
returns jsonb language plpgsql stable security definer set search_path to 'public' as $$
declare v_window int; v_result jsonb;
begin
  select coalesce(nullif(value,'')::int, 21) into v_window
    from app_config where key = 'collections_attribution_days';
  if v_window is null then v_window := 21; end if;

  with case_scope as (
    select cc.* from collection_case cc where (p_llc is null or cc.llc_id = p_llc)
  ),
  -- RECOVERED = money somebody actually went and got.
  --
  -- Three conditions, all required:
  --   1. the invoice was genuinely delinquent when it was paid (past due + grace)
  --   2. a contact was logged on that case in the N days before the payment
  --   3. that contact was a real approach, not the MasterCare weekly statement
  --
  -- The old definition was "any payment after the case opened", which counted
  -- every routine monthly payment by anyone with an open case. For Sep 1-9 that
  -- read $127,848 when 64 of the payments were simply the September billing
  -- cycle being paid on time. A recovery figure that includes money which was
  -- always going to arrive tells you nothing and cannot survive being asked
  -- about.
  --
  -- DISTINCT on the payment: a payment preceded by three contacts is one
  -- recovery, not three.
  recovered as (
    select distinct p.id, p.payment_date, p.amount
    from accounting_payment p
    join accounting_invoice ai on ai.id = p.invoice_id
    join case_scope cc on cc.resident_id = ai.resident_id and cc.payer_alias_id = ai.payer_alias_id
    join collection_effort e on e.collection_case_id = cc.id
      and e.contact_date <= p.payment_date
      and e.contact_date >= p.payment_date - v_window
      and coalesce(e.outcome,'') <> 'statement_sent'
    join payer_alias pa on pa.id = ai.payer_alias_id
    left join billing_profile bp on bp.id = ai.billing_profile_id
    where coalesce(p.is_soft_deleted,false) = false
      and p.payment_date between p_start and p_end
      and ai.due_date is not null
      and p.payment_date > ai.due_date + coalesce(bp.grace_period_days, pa.grace_period_days, 5)
  ),
  efforts as (
    select ce.* from collection_effort ce
    join case_scope cc on cc.id = ce.collection_case_id
    where ce.contact_date between p_start and p_end
  ),
  weekly as (select to_char(date_trunc('week', payment_date),'YYYY-MM-DD') as wk, sum(amount) as amt
             from recovered group by 1),
  outc as (select coalesce(outcome,'unrecorded') as oc, count(*) as n from efforts group by 1),
  lb as (
    select coalesce(nullif(trim(e.performed_by),''),'Unattributed') as person,
           count(*)::int as efforts_n,
           count(distinct e.collection_case_id)::int as cases_n,
           count(*) filter (where e.contact_method='phone')::int as calls_n,
           count(*) filter (where e.contact_method='email')::int as emails_n,
           count(*) filter (where e.outcome='statement_sent')::int as statements_n,
           count(*) filter (where e.outcome='payment_promised')::int as promises_n
    from efforts e group by 1
  ),
  pc as (
    select cad.label as track_label, count(*)::int as n, sum(cc.balance_due) as bal
    from case_scope cc
    join payer_alias pa on pa.id = cc.payer_alias_id
    join collections_cadence cad on cad.track = pa.collections_track
    where cc.status <> 'closed' and cc.oldest_due_date is not null
      and (current_date - cc.oldest_due_date) >= cad.contact_floor_days
      and (cc.last_attempt_date is null
           or (current_date - cc.last_attempt_date) > coalesce(cad.repeat_interval_days,14))
      and not collections_case_stood_down(cc.id)
    group by 1
  ),
  aging as (
    select coalesce(aging_bucket,'unknown') as bucket, count(*)::int as n, sum(balance_due) as bal
    from case_scope where status<>'closed' group by 1
  ),
  prom as (
    select count(*) filter (where status='kept')::int as kept,
           count(*) filter (where status='kept_late')::int as kept_late,
           count(*) filter (where status='partial')::int as partial,
           count(*) filter (where status='broken')::int as broken,
           count(*) filter (where status='pending')::int as pending,
           coalesce(sum(amount) filter (where status='broken'),0) as broken_amount,
           coalesce(sum(amount) filter (where status='pending'),0) as pending_amount
    from promise_to_pay
    where coalesce(created_by,'') <> 'mastercare_remittance_import'
      and status <> 'recorded' and (p_llc is null or llc_id = p_llc)
  )
  select jsonb_build_object(
    'attribution_days',    v_window,
    'total_recovered',     coalesce((select sum(amount) from recovered),0),
    'recovered_count',     (select count(*) from recovered),
    'active_cases',        (select count(*) from case_scope where status='active'),
    'closed_cases',        (select count(*) from case_scope where status='closed'),
    'outstanding_balance', coalesce((select sum(balance_due) from case_scope
                                     where status<>'closed' and coalesce(aging_bucket,'')<>'current'),0),
    'not_yet_due_balance', coalesce((select sum(balance_due) from case_scope
                                     where status<>'closed' and aging_bucket='current'),0),
    'not_yet_due_cases',   (select count(*) from case_scope where status<>'closed' and aging_bucket='current'),
    'total_efforts',       (select count(*) from efforts),
    'cases_touched',       (select count(distinct collection_case_id) from efforts),
    'weekly_recovery', coalesce((select jsonb_agg(jsonb_build_object('week',wk,'amount',amt) order by wk) from weekly),'[]'::jsonb),
    'outcomes',        coalesce((select jsonb_agg(jsonb_build_object('outcome',oc,'count',n) order by n desc) from outc),'[]'::jsonb),
    'aging',           coalesce((select jsonb_agg(jsonb_build_object('bucket',bucket,'cases',n,'balance',bal)) from aging),'[]'::jsonb),
    'leaderboard',     coalesce((select jsonb_agg(jsonb_build_object(
                          'person',person,'efforts',efforts_n,'cases_touched',cases_n,
                          'calls',calls_n,'emails',emails_n,'statements',statements_n,'promises',promises_n)
                          order by efforts_n desc) from lb),'[]'::jsonb),
    'past_cadence',    coalesce((select jsonb_agg(jsonb_build_object(
                          'track',track_label,'cases',n,'balance',bal) order by bal desc) from pc),'[]'::jsonb),
    'promises', (select jsonb_build_object(
                   'kept',kept,'kept_late',kept_late,'partial',partial,'broken',broken,'pending',pending,
                   'broken_amount',broken_amount,'pending_amount',pending_amount,
                   'keep_rate', case when (kept+kept_late+partial+broken)=0 then null
                                else round(100.0*(kept+kept_late)/(kept+kept_late+partial+broken),1) end)
                 from prom)
  ) into v_result;

  return v_result;
end $$;
