-- ============================================================================
-- get_reserve_targets: bank-history fallback for rent/insurance/utilities.
--
-- BUG: rent (510), insurance (500) and utilities (200) were sourced ONLY from
-- the structured tables facility_lease / facility_insurance_policy /
-- facility_utility_account. When a home has no row there — e.g. "#31 Abundant
-- Peace" (facility_id 0d81c832-0670-42ca-9380-7f64c5b2ebb2), which has never
-- had a facility_lease/insurance/utility row entered — the component reads
-- 'missing' even though the cost is fully coded in bank_transaction every
-- month ($3,000/mo to 510, ~$350/mo to 500, and 200 varies month to month).
--
-- FIX: when the structured record is absent for a facility+cost-type, fall
-- back to that facility's trailing coded spend in the matching expense
-- category (510/500/200), averaged over the months actually present in the
-- trailing window (same convention already used for payroll) — reusing the
-- existing p_trailing_months window (cur.tm) rather than inventing a new one.
-- The resulting component is marked status = 'bank_history' (new, distinct
-- from 'ok' and 'missing') so the UI can show it was derived, not entered.
--
-- Precedence: structured record always wins when present. Fallback applies
-- ONLY when the structured record is truly absent. If there is neither a
-- structured record NOR any coded history for that cost type in the window,
-- status stays 'missing' — never a synthesized $0.
-- ============================================================================

create or replace function public.get_reserve_targets(
  p_as_of date default (now() at time zone 'America/Los_Angeles')::date,
  p_trailing_months integer default 3
)
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
with params as (
  select date_trunc('month', p_as_of)::date            as cur_month_start,
         greatest(coalesce(p_trailing_months, 3), 1)    as tm
),
-- Month index of the current (incomplete) month, for month-distance math.
cur as (
  select (extract(year from cur_month_start)*12 + extract(month from cur_month_start))::int as cur_idx,
         tm
  from params
),
-- Operating homes = facilities we actually run (payroll, a lease/utility row, or
-- coded spend). Excludes bed-lease PARTNER facilities, which have none of these.
operating as (
  select f.id, f.name, f.home_number, f.llc_id
  from facility f
  where exists (select 1 from contractor_payment cp where cp.facility_id = f.id)
     or exists (select 1 from facility_lease fl where fl.facility_id = f.id)
     or exists (select 1 from facility_utility_account fu where fu.facility_id = f.id)
     or exists (select 1 from transaction_allocation ta where ta.facility_id = f.id)
),
-- Payroll: reserve payment types, averaged over the months PRESENT in the window
-- (so a not-yet-entered month understates rather than dividing by a full window
-- it never had). months tracks coverage for the partial/ok status.
payroll as (
  select cp.facility_id,
         count(distinct date_trunc('month', cp.pay_date))                                  as months,
         sum(cp.net_amount) / nullif(count(distinct date_trunc('month', cp.pay_date)),0)   as monthly
  from contractor_payment cp, cur
  where cp.facility_id is not null
    and cp.payment_type in ('contractor_payout','transportation')
    and (cur.cur_idx - (extract(year from cp.pay_date)*12 + extract(month from cp.pay_date))) between 1 and cur.tm
  group by cp.facility_id
),
-- Fixed structured costs. A missing row or NULL amount stays NULL = "not entered"
-- (never coalesced to 0). Utilities is complete only if the home has >=1 utility
-- account AND none of its active accounts has a NULL typical_amount.
rent as (
  select fl.facility_id, max(coalesce(fl.total_monthly_rent, fl.monthly_rent)) as monthly
  from facility_lease fl
  where coalesce(fl.status,'active') <> 'inactive'
  group by fl.facility_id
),
insurance as (
  select p.facility_id, sum(p.premium_total) / 12.0 as monthly
  from facility_insurance_policy p
  where coalesce(p.is_active, true) and p.premium_total is not null
  group by p.facility_id
),
utilities as (
  select u.facility_id,
         sum(u.typical_amount)                                              as monthly,
         count(*)                                                           as n_accounts,
         count(*) filter (where u.typical_amount is null)                   as n_null_amount
  from facility_utility_account u
  where coalesce(u.status,'active') <> 'inactive'
  group by u.facility_id
),
-- Bank-history fallback for rent/insurance/utilities: used ONLY when the
-- matching structured table above has no row for the facility. Averaged over
-- the months actually present in the trailing window (mirrors payroll).
rent_fallback as (
  select ta.facility_id,
         count(distinct date_trunc('month', bt.transaction_date))                                as months,
         sum(ta.amount) / nullif(count(distinct date_trunc('month', bt.transaction_date)),0)     as monthly
  from transaction_allocation ta
  join bank_transaction bt on bt.id = ta.bank_transaction_id
  join expense_category ec on ec.id = ta.expense_category_id
  cross join cur
  where ec.code = '510'
    and (cur.cur_idx - (extract(year from bt.transaction_date)*12 + extract(month from bt.transaction_date))) between 1 and cur.tm
  group by ta.facility_id
),
insurance_fallback as (
  select ta.facility_id,
         count(distinct date_trunc('month', bt.transaction_date))                                as months,
         sum(ta.amount) / nullif(count(distinct date_trunc('month', bt.transaction_date)),0)     as monthly
  from transaction_allocation ta
  join bank_transaction bt on bt.id = ta.bank_transaction_id
  join expense_category ec on ec.id = ta.expense_category_id
  cross join cur
  where ec.code = '500'
    and (cur.cur_idx - (extract(year from bt.transaction_date)*12 + extract(month from bt.transaction_date))) between 1 and cur.tm
  group by ta.facility_id
),
utilities_fallback as (
  select ta.facility_id,
         count(distinct date_trunc('month', bt.transaction_date))                                as months,
         sum(ta.amount) / nullif(count(distinct date_trunc('month', bt.transaction_date)),0)     as monthly
  from transaction_allocation ta
  join bank_transaction bt on bt.id = ta.bank_transaction_id
  join expense_category ec on ec.id = ta.expense_category_id
  cross join cur
  where ec.code = '200'
    and (cur.cur_idx - (extract(year from bt.transaction_date)*12 + extract(month from bt.transaction_date))) between 1 and cur.tm
  group by ta.facility_id
),
-- Opex history: reserve + facility categories WITHOUT a structured source.
-- Per category, average over its own window (coalesce(smoothing, tm)); divide by
-- that fixed window (smoothing denominator for taxes). Then sum per home.
opex_cat as (
  select ta.facility_id,
         ec.id as cat_id,
         coalesce(ec.reserve_smoothing_months, cur.tm)                      as win,
         sum(ta.amount)                                                     as total,
         count(distinct date_trunc('month', bt.transaction_date))          as months_present
  from transaction_allocation ta
  join bank_transaction bt on bt.id = ta.bank_transaction_id
  join expense_category ec on ec.id = ta.expense_category_id
  cross join cur
  where ec.reserve_class = 'reserve'
    and ec.cost_scope = 'facility'
    and ec.code not in ('200','500','510','320','260')   -- structured/dedicated sources
    and (cur.cur_idx - (extract(year from bt.transaction_date)*12 + extract(month from bt.transaction_date)))
        between 1 and coalesce(ec.reserve_smoothing_months, cur.tm)
  group by ta.facility_id, ec.id, coalesce(ec.reserve_smoothing_months, cur.tm)
),
opex as (
  select facility_id,
         sum(total / win)                        as monthly,
         max(months_present)                     as months_present
  from opex_cat
  group by facility_id
),
-- Does the home run a bed-lease program at all? (Used only to mark bed lease
-- 'n/a' vs relevant; the dollars live at the LLC rollup below.)
-- Per-home assembly.
home as (
  select o.id as facility_id, o.name, o.home_number, o.llc_id,
         pr.monthly   as payroll_amt,   pr.months as payroll_months,
         rt.monthly   as rent_amt,      rf.monthly as rent_fallback_amt,
         ins.monthly  as insurance_amt, insf.monthly as insurance_fallback_amt,
         ut.monthly   as utilities_amt, ut.n_accounts as util_accts, ut.n_null_amount as util_nulls,
                                          utf.monthly as utilities_fallback_amt,
         ox.monthly   as opex_amt,      ox.months_present as opex_months
  from operating o
  left join payroll            pr   on pr.facility_id   = o.id
  left join rent                rt   on rt.facility_id    = o.id
  left join rent_fallback       rf   on rf.facility_id    = o.id
  left join insurance           ins  on ins.facility_id   = o.id
  left join insurance_fallback  insf on insf.facility_id  = o.id
  left join utilities           ut   on ut.facility_id    = o.id
  left join utilities_fallback  utf  on utf.facility_id   = o.id
  left join opex                ox   on ox.facility_id    = o.id
),
home_status as (
  select h.*, cur.tm,
    -- final component amounts: structured record always wins; fall back to
    -- coded bank history only when the structured record is absent.
    coalesce(h.rent_amt, h.rent_fallback_amt)                                   as rent_final,
    coalesce(h.insurance_amt, h.insurance_fallback_amt)                        as insurance_final,
    case when h.util_accts is not null and h.util_nulls = 0 then h.utilities_amt
         else h.utilities_fallback_amt end                                      as utilities_final,
    -- component statuses
    case when h.payroll_amt is null then 'missing'
         when h.payroll_months < cur.tm then 'partial' else 'ok' end          as payroll_status,
    case when h.rent_amt is not null then 'ok'
         when h.rent_fallback_amt is not null then 'bank_history'
         else 'missing' end                                                    as rent_status,
    case when h.insurance_amt is not null then 'ok'
         when h.insurance_fallback_amt is not null then 'bank_history'
         else 'missing' end                                                    as insurance_status,
    case when h.util_accts is not null and h.util_nulls = 0 then 'ok'
         when h.utilities_fallback_amt is not null then 'bank_history'
         else 'missing' end                                                    as utilities_status,
    case when h.opex_amt is null then 'missing'
         when h.opex_months < cur.tm then 'partial' else 'ok' end             as opex_status
  from home h cross join cur
),
home_calc as (
  select hs.*,
    -- floor monthly reserve = sum of the components we DO have (structured or
    -- bank-history fallback)
    ( coalesce(hs.payroll_amt,0) + coalesce(hs.rent_final,0) + coalesce(hs.insurance_final,0)
      + coalesce(hs.utilities_final,0) + coalesce(hs.opex_amt,0) )               as monthly_sum,
    -- how many required components have any value at all
    ( (hs.payroll_amt is not null)::int + (hs.rent_final is not null)::int
      + (hs.insurance_final is not null)::int + (hs.utilities_final is not null)::int
      + (hs.opex_amt is not null)::int )                                       as present_count,
    ( array_remove(array[
        case when hs.payroll_status   = 'missing' then 'payroll'   end,
        case when hs.rent_status      = 'missing' then 'rent'      end,
        case when hs.insurance_status = 'missing' then 'insurance' end,
        case when hs.utilities_status = 'missing' then 'utilities' end,
        case when hs.opex_status      = 'missing' then 'opex'      end
      ], null) )                                                               as missing
  from home_status hs
),
home_json as (
  select hc.llc_id, hc.facility_id,
    jsonb_build_object(
      'facility_id', hc.facility_id,
      'facility_name', hc.name,
      'home_number', hc.home_number,
      'llc_id', hc.llc_id,
      'components', jsonb_build_object(
        'payroll',   jsonb_build_object('amount', round(hc.payroll_amt,2),   'status', hc.payroll_status,   'months', hc.payroll_months),
        'rent',      jsonb_build_object('amount', round(hc.rent_final,2),      'status', hc.rent_status),
        'insurance', jsonb_build_object('amount', round(hc.insurance_final,2), 'status', hc.insurance_status),
        'utilities', jsonb_build_object('amount', round(hc.utilities_final,2), 'status', hc.utilities_status),
        'opex',      jsonb_build_object('amount', round(hc.opex_amt,2),      'status', hc.opex_status, 'months', hc.opex_months)
      ),
      -- monthly_reserve is NULL (not 0) when the home has NO component at all.
      'monthly_reserve', case when hc.present_count = 0 then null else round(hc.monthly_sum,2) end,
      'reserve_target',  case when hc.present_count = 0 then null else round(hc.monthly_sum * 3,2) end,
      'is_complete', (array_length(hc.missing,1) is null),
      'missing', to_jsonb(hc.missing)
    ) as j
  from home_calc hc
),
-- LLC-level reserve lines held OFF the homes: corporate opex + bed lease.
corp_opex as ( -- reserve + corporate categories, averaged per LLC over the window
  select f.llc_id,
         sum(ta.amount) / cur.tm as monthly
  from transaction_allocation ta
  join bank_transaction bt on bt.id = ta.bank_transaction_id
  join expense_category ec on ec.id = ta.expense_category_id
  join facility f on f.id = ta.facility_id
  cross join cur
  where ec.reserve_class = 'reserve' and ec.cost_scope = 'corporate'
    and (cur.cur_idx - (extract(year from bt.transaction_date)*12 + extract(month from bt.transaction_date))) between 1 and cur.tm
  group by f.llc_id, cur.tm
),
bed_lease as ( -- bed_lease_monthly_owed rolled to the paying LLC, averaged over window
  select f.llc_id,
         count(distinct date_trunc('month', b.month))                          as months,
         sum(b.owed) / nullif(count(distinct date_trunc('month', b.month)),0)  as monthly
  from bed_lease_monthly_owed b
  join facility f on f.id = b.facility_id
  cross join cur
  where (cur.cur_idx - (extract(year from b.month)*12 + extract(month from b.month))) between 1 and cur.tm
  group by f.llc_id
),
-- Latest known cash per LLC = sum over that LLC's accounts of each account's most
-- recent closing_balance. NULL when no balance has been entered (never 0).
cash_latest as (
  select distinct on (bsb.bank_account_id)
         ba.llc_id, bsb.bank_account_id, bsb.closing_balance, bsb.period_end
  from bank_statement_balance bsb
  join bank_account ba on ba.id = bsb.bank_account_id
  where bsb.closing_balance is not null
  order by bsb.bank_account_id, bsb.period_end desc
),
llc_cash as (
  select llc_id, sum(closing_balance) as cash, max(period_end) as as_of
  from cash_latest group by llc_id
),
llc_home_roll as (
  select hc.llc_id,
         sum(hc.monthly_sum) filter (where hc.present_count > 0)  as facility_monthly,
         count(*)                                                 as n_homes,
         count(*) filter (where array_length(hc.missing,1) is not null) as n_incomplete
  from home_calc hc
  group by hc.llc_id
),
llc_ids as (
  select llc_id from llc_home_roll
  union select llc_id from corp_opex
  union select llc_id from bed_lease
),
llc_json as (
  select jsonb_build_object(
    'llc_id', li.llc_id,
    'llc_name', l.name,
    'facility_monthly', round(coalesce(hr.facility_monthly,0),2),
    'homes', coalesce(hr.n_homes,0),
    'homes_incomplete', coalesce(hr.n_incomplete,0),
    'corporate_monthly', round(coalesce(co.monthly,0),2),
    'bed_lease', jsonb_build_object('amount', round(bl.monthly,2), 'status',
                   case when bl.monthly is null then 'n/a' else 'ok' end),
    'monthly_reserve', round(coalesce(hr.facility_monthly,0) + coalesce(co.monthly,0) + coalesce(bl.monthly,0), 2),
    'reserve_target',  round((coalesce(hr.facility_monthly,0) + coalesce(co.monthly,0) + coalesce(bl.monthly,0)) * 3, 2),
    -- complete only when every member home is complete (corporate/bed-lease are
    -- averages that always have a value where they exist).
    'is_complete', coalesce(hr.n_incomplete,0) = 0,
    'cash', case when lc.cash is null
                 then jsonb_build_object('present', false)
                 else jsonb_build_object('present', true, 'closing_balance', round(lc.cash,2), 'as_of', lc.as_of) end,
    'coverage_ratio', case
        when lc.cash is null then null
        when (coalesce(hr.facility_monthly,0)+coalesce(co.monthly,0)+coalesce(bl.monthly,0)) = 0 then null
        else round(lc.cash / ((coalesce(hr.facility_monthly,0)+coalesce(co.monthly,0)+coalesce(bl.monthly,0)) * 3), 3) end
  ) as j
  from llc_ids li
  left join llc_home_roll hr on hr.llc_id = li.llc_id
  left join corp_opex co on co.llc_id = li.llc_id
  left join bed_lease bl on bl.llc_id = li.llc_id
  left join llc_cash lc on lc.llc_id = li.llc_id
  left join llc l on l.llc_id = li.llc_id
)
select jsonb_build_object(
  'as_of', p_as_of,
  'trailing_months', (select tm from params),
  'generated_at', now(),
  'facilities', coalesce((select jsonb_agg(j order by (j->>'facility_name')) from home_json), '[]'::jsonb),
  'llcs', coalesce((select jsonb_agg(j order by (j->>'llc_id')) from llc_json), '[]'::jsonb)
);
$$;

comment on function public.get_reserve_targets(date, integer) is
  'Generates per-home cash-reserve targets (3x monthly reserve cost) rolling up to LLC, from contractor_payment (payroll), facility_lease/insurance/utility (fixed costs, falling back to trailing coded bank history in expense categories 510/500/200 respectively when no structured record exists -- status ''bank_history'' in that case), transaction_allocation (opex), and bed_lease_monthly_owed (LLC-level). Reserve/discretionary and facility/corporate come from expense_category config. A missing component (no structured record AND no coded history) is reported as such (is_complete=false, missing[]) and never counted as $0. Cash comparison is LLC-level from bank_statement_balance.';

grant execute on function public.get_reserve_targets(date, integer) to authenticated;
