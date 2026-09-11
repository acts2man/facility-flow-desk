-- Recovered from supabase_migrations.schema_migrations. Already applied in production. Do not edit.
-- performed_by is a TEXT display name, not a uuid. Resolve the caller to a name.
create or replace function stamp_collection_effort_actor()
returns trigger language plpgsql security definer as $$
declare v_name text;
begin
  if new.performed_by is null or trim(new.performed_by) = '' then
    select coalesce(
             nullif(trim(up.display_name),''),
             nullif(trim(coalesce(up.first_name,'')||' '||coalesce(up.last_name,'')),''),
             up.email)
      into v_name
      from user_profile up where up.id = auth.uid();
    new.performed_by := coalesce(v_name, 'Unattributed');
  end if;
  return new;
end $$;

alter table collection_effort alter column performed_by drop default;

create or replace function get_collections_performance(
  p_start date, p_end date, p_llc text default null
)
returns jsonb language sql stable security definer as $$
with case_scope as (
  select cc.* from collection_case cc where (p_llc is null or cc.llc_id = p_llc)
),
recovered as (
  select p.payment_date, p.amount
  from accounting_payment p
  join accounting_invoice ai on ai.id = p.invoice_id
  join case_scope cc on cc.resident_id = ai.resident_id
                    and cc.payer_alias_id = ai.payer_alias_id
  where coalesce(p.is_soft_deleted,false) = false
    and p.payment_date between p_start and p_end
),
efforts as (
  select ce.* from collection_effort ce
  join case_scope cc on cc.id = ce.collection_case_id
  where ce.contact_date between p_start and p_end
),
weekly as (
  select to_char(date_trunc('week', payment_date),'YYYY-MM-DD') as wk, sum(amount) as amt
  from recovered group by 1
),
outc as (select coalesce(outcome,'unrecorded') as oc, count(*) as n from efforts group by 1),
lb as (
  select coalesce(nullif(trim(e.performed_by),''),'Unattributed') as person,
         count(*)::int as efforts_n,
         count(distinct e.collection_case_id)::int as cases_n,
         count(*) filter (where e.contact_method='phone')::int as calls_n,
         count(*) filter (where e.contact_method='email')::int as emails_n,
         count(*) filter (where e.outcome ilike '%promise%')::int as promises_n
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
  group by 1
)
select jsonb_build_object(
  'total_recovered',     coalesce((select sum(amount) from recovered),0),
  'active_cases',        (select count(*) from case_scope where status='active'),
  'closed_cases',        (select count(*) from case_scope where status='closed'),
  'outstanding_balance', coalesce((select sum(balance_due) from case_scope where status<>'closed'),0),
  'total_efforts',       (select count(*) from efforts),
  'cases_touched',       (select count(distinct collection_case_id) from efforts),
  'weekly_recovery', coalesce((select jsonb_agg(jsonb_build_object('week',wk,'amount',amt) order by wk) from weekly),'[]'::jsonb),
  'outcomes',        coalesce((select jsonb_agg(jsonb_build_object('outcome',oc,'count',n) order by n desc) from outc),'[]'::jsonb),
  'leaderboard',     coalesce((select jsonb_agg(jsonb_build_object(
                        'person',person,'efforts',efforts_n,'cases_touched',cases_n,
                        'calls',calls_n,'emails',emails_n,'promises',promises_n)
                        order by efforts_n desc) from lb),'[]'::jsonb),
  'past_cadence',    coalesce((select jsonb_agg(jsonb_build_object(
                        'track',track_label,'cases',n,'balance',bal)
                        order by bal desc) from pc),'[]'::jsonb)
);
$$;

grant execute on function get_collections_performance(date, date, text) to authenticated;
