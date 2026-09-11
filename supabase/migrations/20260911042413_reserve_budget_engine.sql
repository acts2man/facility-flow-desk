-- ============================================================================
-- Reserve budget engine — per-home cash-reserve targets GENERATED from cleared,
-- coded, reconciled data, rolling up to LLC.
--
-- WHAT THIS IS. The owner needs a CASH RESERVE TARGET per operating home: how
-- much must sit in the bank to cover three months of the costs that CONTINUE
-- regardless of occupancy or revenue (rent, payroll, utilities, insurance,
-- food). Discretionary spend (bonuses, one-off projects) is visible for
-- planning but EXCLUDED from the target. The figures are generated here from
-- source data, never hand-entered.
--
-- WHERE EACH RESERVE COMPONENT COMES FROM (verified against live data):
--   * Payroll  -> contractor_payment (the consolidated payroll ledger; 89% of
--                 rows carry facility_id, ~28 months deep). reserve payment
--                 types only: 'contractor_payout' + 'transportation'. 'bonus' is
--                 discretionary; 'loan_advance'/'rate_correction' are not costs.
--                 NOT disbursement_entry / check_register — contractor_payment
--                 was BACKFILLED from those, so summing them too double-counts.
--   * Rent     -> facility_lease.total_monthly_rent (flat known monthly amount).
--   * Insurance-> facility_insurance_policy: premium_total / 12 (honest monthly
--                 amortization of the ANNUAL premium, independent of the payment
--                 cadence — amount_per_payment x number_of_payments is the annual
--                 total spread over N installments, not 12).
--   * Utilities-> facility_utility_account.typical_amount, summed per home.
--   * Opex     -> transaction_allocation x bank_transaction, reserve+facility
--                 categories that have NO dedicated structured source (food,
--                 supplies, maintenance, cleaning, laundry, transport, taxes).
--                 Categories WITH a structured source (200/500/510 = utilities/
--                 insurance/rent, 320 = payroll, 260 = bed lease) are excluded
--                 here so a cost is never counted twice.
--   * Bed lease-> bed_lease_monthly_owed. This is an LLC-LEVEL obligation, NOT a
--                 per-home cost: its facility_id points at PARTNER homes where
--                 our bed-lease residents are placed, and every row rolls up to
--                 ONE LLC (the bed-lease/placement entity). It is added at the
--                 LLC rollup, never spread onto an operating home.
--
-- CLASSIFICATION IS DATA, NOT CODE. reserve_class and cost_scope live on
-- expense_category so the owner can re-classify a category (reserve <->
-- discretionary, facility <-> corporate) WITHOUT a deploy. It is a FIXED
-- ORG-WIDE rule: the same category means the same thing in every home and every
-- LLC, so the roll-up stays meaningful and no one can shrink a reserve target by
-- reclassifying per-LLC.
--
-- NOT-YET-ENTERED IS NEVER ZERO (non-negotiable). A home never displays a
-- confident reserve number while a component is missing. A missing structured
-- row (rent/insurance/utilities) or a home with no coded opex reads as
-- 'missing' — the RPC returns is_complete=false and lists what is missing, so
-- the UI shows "reserve >= $X (incomplete)" or "insufficient data", NEVER $0. A
-- $0 reserve read as "this home costs nothing" is the one failure that would
-- make this tool worse than having none.
--
-- CASH COMPARISON IS LLC-LEVEL. bank_account maps to an LLC only (no
-- facility_id), so the per-home target rolls up and the reserve-vs-cash
-- comparison happens at the LLC. Cash comes from bank_statement_balance (latest
-- closing_balance per account, summed per LLC); that table is empty today, so
-- the comparison reports cash "not entered" until balances are recorded — again,
-- never $0.
-- ============================================================================

-- ---------------------------------------------------------------------------
-- 1. Classification config on expense_category (data-driven, org-wide).
-- ---------------------------------------------------------------------------
alter table public.expense_category
  add column if not exists reserve_class text
    check (reserve_class in ('reserve', 'discretionary', 'exclude')),
  add column if not exists cost_scope text
    check (cost_scope in ('facility', 'corporate')),
  -- Trailing-average window override, in months, for a lumpy recurring cost.
  -- NULL = use the caller's standard window (default 3). 530 Taxes & Government
  -- uses 12 so a quarterly/annual tax payment is smoothed rather than spiking
  -- the month it clears.
  add column if not exists reserve_smoothing_months integer;

comment on column public.expense_category.reserve_class is
  'Cash-reserve classification, FIXED org-wide (same category = same class in every home/LLC): ''reserve'' = continues regardless of occupancy/revenue and counts toward the 3-month target; ''discretionary'' = visible for planning but excluded from the target; ''exclude'' = never in the reserve model (income, non-cash, balance-sheet, or unclassifiable). Editable without a deploy — the reserve engine reads it live.';
comment on column public.expense_category.cost_scope is
  '''facility'' = a per-home operating cost (spread onto the home that incurred it); ''corporate'' = an LLC-level overhead cost HELD AT THE LLC in the roll-up, never spread across homes. Only meaningful when reserve_class <> ''exclude''.';
comment on column public.expense_category.reserve_smoothing_months is
  'Trailing-average window (months) for a lumpy recurring reserve cost; NULL uses the caller''s standard window. 530 Taxes & Government = 12.';

-- Backfill the fixed org-wide rule (owner-confirmed). By category CODE so it is
-- stable across environments. Any category not listed falls through to the
-- final income/non-expense sweep as 'exclude'.
update public.expense_category set reserve_class='reserve',       cost_scope='facility'  where code in ('100','110','200','210','220','230','240','260','320','500','510','520');
update public.expense_category set reserve_class='reserve',       cost_scope='facility', reserve_smoothing_months=12 where code = '530';
update public.expense_category set reserve_class='reserve',       cost_scope='corporate' where code in ('400','410','550');
update public.expense_category set reserve_class='discretionary', cost_scope='facility'  where code in ('120','225','330','3700','3710','3720','420','250');
-- 560 Consulting Fees: coding is CONFIRMED correct — these are genuine consulting
-- fees (consulting agreements are being put in place). It is NOT under review and
-- nothing gets recoded. Classified discretionary+corporate for now.
-- OPEN QUESTION for Troy, once the agreements are signed and the recurring amount
-- is known: if consulting becomes a STANDING MONTHLY obligation, 560 is a RESERVE
-- cost, not discretionary, and belongs inside the 3-month cash target. It is
-- material — LLC-0002 alone ran $135,000 across four months (Jan $25k, Mar $45k,
-- Apr $40k, May $25k); if that recurs monthly it materially raises that LLC's
-- reserve target. Leave 560 discretionary until the recurring amount is confirmed,
-- then flip reserve_class to 'reserve' (a one-line data change, no engine change).
update public.expense_category set reserve_class='discretionary', cost_scope='corporate' where code in ('430','560');
update public.expense_category set reserve_class='exclude',       cost_scope=null        where code in ('150','226','540','999');
-- Income (6xx, 970) and non-expense (9xx) are never part of the reserve model.
update public.expense_category
  set reserve_class='exclude', cost_scope=null
  where reserve_class is null
    and (account_type in ('income','non_expense') or left(coalesce(code,''),1) in ('6','9'));

-- ---------------------------------------------------------------------------
-- 2. get_reserve_targets(p_as_of, p_trailing_months) -> jsonb
--    One read-only call powers the whole Reserve view. SECURITY INVOKER: it
--    reads the same finance tables the caller already sees (permissive
--    authenticated RLS), so it grants no new visibility.
-- ---------------------------------------------------------------------------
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
         rt.monthly   as rent_amt,
         ins.monthly  as insurance_amt,
         ut.monthly   as utilities_amt, ut.n_accounts as util_accts, ut.n_null_amount as util_nulls,
         ox.monthly   as opex_amt,      ox.months_present as opex_months
  from operating o
  left join payroll   pr  on pr.facility_id  = o.id
  left join rent      rt  on rt.facility_id  = o.id
  left join insurance ins on ins.facility_id = o.id
  left join utilities ut  on ut.facility_id  = o.id
  left join opex      ox  on ox.facility_id  = o.id
),
home_status as (
  select h.*, cur.tm,
    -- component statuses
    case when h.payroll_amt is null then 'missing'
         when h.payroll_months < cur.tm then 'partial' else 'ok' end          as payroll_status,
    case when h.rent_amt is null then 'missing' else 'ok' end                 as rent_status,
    case when h.insurance_amt is null then 'missing' else 'ok' end            as insurance_status,
    case when h.util_accts is null then 'missing'
         when h.util_nulls > 0 then 'missing' else 'ok' end                   as utilities_status,
    case when h.opex_amt is null then 'missing'
         when h.opex_months < cur.tm then 'partial' else 'ok' end             as opex_status
  from home h cross join cur
),
home_calc as (
  select hs.*,
    -- floor monthly reserve = sum of the components we DO have
    ( coalesce(hs.payroll_amt,0) + coalesce(hs.rent_amt,0) + coalesce(hs.insurance_amt,0)
      + coalesce(hs.utilities_amt,0) + coalesce(hs.opex_amt,0) )               as monthly_sum,
    -- how many required components have any value at all
    ( (hs.payroll_amt is not null)::int + (hs.rent_amt is not null)::int
      + (hs.insurance_amt is not null)::int + (hs.utilities_amt is not null)::int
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
        'rent',      jsonb_build_object('amount', round(hc.rent_amt,2),      'status', hc.rent_status),
        'insurance', jsonb_build_object('amount', round(hc.insurance_amt,2), 'status', hc.insurance_status),
        'utilities', jsonb_build_object('amount', round(hc.utilities_amt,2), 'status', hc.utilities_status),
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
  'Generates per-home cash-reserve targets (3x monthly reserve cost) rolling up to LLC, from contractor_payment (payroll), facility_lease/insurance/utility (fixed costs), transaction_allocation (opex), and bed_lease_monthly_owed (LLC-level). Reserve/discretionary and facility/corporate come from expense_category config. A missing component is reported as such (is_complete=false, missing[]) and never counted as $0. Cash comparison is LLC-level from bank_statement_balance.';

grant execute on function public.get_reserve_targets(date, integer) to authenticated;
