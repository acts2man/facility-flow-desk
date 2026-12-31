-- Checks Not in Bank: a READ-ONLY report of checks posted to the CRM that are not tied to a bank deposit
-- and not marked cash not deposited, with the best-guess deposit (or why none was found) for each.
--
-- Writes nothing. No table, trigger, policy or cron job is created. One function:
--   public.checks_not_in_bank_report(p_from date, p_to date, p_llc text, p_include_matches boolean)
--
-- Who: the same seats that can read bank lines (public.can_use_billing_money_tables(), the predicate of the
-- bank_transaction / bank_account SELECT policies). Anyone else gets 42501. SECURITY INVOKER, so row security
-- on every table still applies; the explicit gate exists because without bank lines every check would look
-- "not found".
--
-- Matching rules:
--  * One physical check = every row recorded for it: check payment rows (accounting_payment, method check) AND
--    the resident-funds part (pni_transaction deposits) sharing a check_group_id, or the same company and check
--    number within 10 days. Its amount is the total of all of them (a rent + personal-funds check, or one check
--    for two residents, is one check at the full amount). A row already tied to a bank line is never grouped
--    with an untied row (that means a duplicate or a mistyped number).
--  * Tied = any row has bank_transaction_id, or a payment row has a bank_payment_match row. Cash not deposited
--    on any row = left out.
--  * A bank credit is free when no live payment, bank_payment_match, PNI row or transaction_allocation uses it.
--    Deposited = a free credit of the same amount from 30 days before to 60 days after the check date: same
--    company, or another company when the line reads as a check deposit (mobile / remote / branch / ATM /
--    teller, whole words). Same company wins. Each credit is used once; checks take them in date order,
--    nearest date first.
--  * "Shares a deposit" = a check got a deposit another check also wanted (or wanted one and got none).
--  * "Deposited with other checks" = a free check-type deposit equal to 2-5 still-unmatched checks of one
--    company (taken one deposit at a time in date order, fewest checks first, each check used once; only the
--    12 nearest-dated candidates per deposit are tried, so the search stays small).
--  * Electronic = check number starting 01-, PNI, ACH or EFT. Likely double entry = same company and number
--    on two checks.
-- Checks dated up to 100 days before p_from take part in the matching (so an older check can claim its own
-- deposit first) but are not returned. Same-amount matches are returned only with p_include_matches. A check
-- recorded only as resident funds (no payment row) is not listed. Two different payers' checks with the same
-- company and number within 10 days are treated as one check (most are one check covering two residents).
-- A check whose only same-company deposit was taken by another check is shown as sharing a deposit; it is
-- not then matched to another company's deposit.

create or replace function public.checks_not_in_bank_report(
  p_from date default null,
  p_to   date default null,
  p_llc  text default null,
  p_include_matches boolean default false
)
returns table (
  status            text,
  reason            text,
  check_date        date,
  amount            numeric,
  pni_amount        numeric,
  check_number      text,
  resident_names    text,
  home_name         text,
  llc_id            text,
  payment_count     integer,
  has_photo         boolean,
  bank_transaction_id uuid,
  bank_date         date,
  bank_llc_id       text,
  bank_description  text,
  bank_data_through date,
  payment_ids       uuid[]
)
language plpgsql
stable
security invoker
set search_path = public, pg_temp
as $fn$
#variable_conflict use_column
declare
  v_to   date := coalesce(p_to, (now() at time zone 'America/Los_Angeles')::date);
  v_from date := coalesce(p_from, coalesce(p_to, (now() at time zone 'America/Los_Angeles')::date) - 90);
begin
  if not coalesce(public.can_use_billing_money_tables(), false) then
    raise exception 'Not allowed: this report needs access to bank data.' using errcode = '42501';
  end if;
  if v_from > v_to then
    raise exception 'The start date is after the end date.' using errcode = '22023';
  end if;
  if v_to - v_from > 400 then
    raise exception 'Choose a range of 400 days or less.' using errcode = '22023';
  end if;

  return query
  with recursive
  p as (
    select ap.id, true is_pay, ap.llc_id, ap.payment_date, ap.amount, ap.reference_number, ap.check_group_id,
      (ap.bank_transaction_id is not null
        or exists (select 1 from public.bank_payment_match m where m.payment_id = ap.id)) linked,
      coalesce(ap.cash_not_deposited, false) cnd, ap.facility_id, ap.resident_id,
      (ap.attachment_urls is not null and cardinality(ap.attachment_urls) > 0) photo
    from public.accounting_payment ap
     where ap.method = 'check' and ap.status = 'completed'
       and not coalesce(ap.is_soft_deleted, false)
       and ap.payment_date between v_from - 100 and v_to
    union all
    select pt.id, false, pt.llc_id, pt.transaction_date, pt.amount, pt.reference_number, pt.check_group_id,
      pt.bank_transaction_id is not null, coalesce(pt.cash_not_deposited, false), null::uuid, pt.resident_id,
      pt.receipt_url is not null and pt.receipt_url <> ''
    from public.pni_transaction pt
     where pt.txn_type = 'deposit' and pt.voided_at is null and pt.deleted_at is null
       and (pt.payment_method = 'check' or (pt.payment_method is null and (pt.check_group_id is not null
            or coalesce(pt.reference_number, '') ~ '[0-9]')))
       and pt.transaction_date between v_from - 100 and v_to
  ),
  k0 as (
    select p.*,
      upper(regexp_replace(coalesce(p.reference_number, ''), '[^0-9A-Za-z]', '', 'g')) refn,
      case when p.check_group_id is not null then 'g:' || p.check_group_id::text
           when coalesce(p.reference_number, '') ~ '[0-9]'
             then 'r:' || coalesce(p.llc_id, '') || ':' || upper(regexp_replace(p.reference_number, '[^0-9A-Za-z]', '', 'g'))
                  || ':' || p.linked::text
           else 'p:' || p.id::text end kb0
    from p
  ),
  k1b as (
    select k0.*, case when k0.kb0 like 'r:%'
                       and k0.payment_date - lag(k0.payment_date) over (partition by k0.kb0 order by k0.payment_date, k0.id) > 10
                      then 1 else 0 end brk0
    from k0
  ),
  k1 as (
    select k1b.*, k1b.kb0 || ':' || sum(k1b.brk0) over (partition by k1b.kb0 order by k1b.payment_date, k1b.id) kb
    from k1b
  ),
  kg as (
    select k1.kb, min(k1.llc_id) g_llc, coalesce(min(nullif(k1.refn, '')), '') g_ref, min(k1.payment_date) g_d,
           bool_or(k1.linked) g_lk
    from k1 group by k1.kb
  ),
  kg2 as (
    select kg.*, case when kg.g_ref ~ '[0-9]'
                       and kg.g_d - lag(kg.g_d) over (partition by kg.g_llc, kg.g_ref, kg.g_lk order by kg.g_d, kg.kb) > 10
                      then 1 else 0 end brk
    from kg
  ),
  kg3 as (
    select kg2.kb, case when kg2.g_ref ~ '[0-9]'
      then 'm:' || coalesce(kg2.g_llc, '') || ':' || kg2.g_ref || ':' || kg2.g_lk::text || ':'
           || sum(kg2.brk) over (partition by kg2.g_llc, kg2.g_ref, kg2.g_lk order by kg2.g_d, kg2.kb)
      else kg2.kb end ck
    from kg2
  ),
  k3 as (select k1.*, kg3.ck from k1 join kg3 on kg3.kb = k1.kb),
  chk as (
    select k3.ck,
      min(k3.llc_id) c_llc,
      min(k3.payment_date) c_date,
      sum(k3.amount) c_amount,
      bool_or(k3.linked) c_linked,
      bool_or(k3.cnd) c_cnd,
      bool_or(k3.is_pay) c_has_pay,
      coalesce(sum(k3.amount) filter (where not k3.is_pay), 0) c_pni,
      btrim(min(k3.reference_number)) c_no,
      coalesce(min(nullif(k3.refn, '')), '') c_ref,
      (array_agg(k3.facility_id order by k3.amount desc, k3.id) filter (where k3.facility_id is not null))[1] c_fac,
      array_agg(k3.id order by k3.payment_date, k3.id) filter (where k3.is_pay) c_ids,
      array_agg(distinct k3.resident_id) filter (where k3.resident_id is not null) c_res,
      (count(*) filter (where k3.is_pay))::int c_rows,
      bool_or(k3.photo) c_photo
    from k3 group by k3.ck
  ),
  open_chk as (select * from chk where chk.c_has_pay and not chk.c_linked and not chk.c_cnd and chk.c_amount is not null),
  bc as (
    select bt.id b_id, bt.llc_id b_llc, bt.transaction_date b_date, bt.amount b_amount, bt.description b_desc,
      (coalesce(bt.description, '') ~* '(\m(mobile|remote|branch|atm|teller|edeposit)\M|e-deposit|deposit made in|check dep|chk dep)') b_checkish
    from public.bank_transaction bt
    where bt.direction = 'credit' and bt.transaction_date >= v_from - 130
      and not exists (select 1 from public.accounting_payment x
                       where x.bank_transaction_id = bt.id and not coalesce(x.is_soft_deleted, false))
      and not exists (select 1 from public.bank_payment_match m where m.bank_transaction_id = bt.id)
      and not exists (select 1 from public.pni_transaction x
                       where x.bank_transaction_id = bt.id and x.voided_at is null and x.deleted_at is null)
      and not exists (select 1 from public.transaction_allocation x where x.bank_transaction_id = bt.id)
  ),
  cand as (
    select o.ck, b.b_id, b.b_date, (b.b_llc is distinct from o.c_llc) other_co
    from open_chk o join bc b on b.b_amount = o.c_amount
     and b.b_date between o.c_date - 30 and o.c_date + 60
     and (b.b_llc = o.c_llc or b.b_checkish)
  ),
  cand2 as (
    select c.* from cand c
    where not c.other_co or not exists (select 1 from cand d where d.ck = c.ck and not d.other_co)
  ),
  oc as (
    select o.ck, o.c_date, row_number() over (order by o.c_date, o.ck) i
    from open_chk o where exists (select 1 from cand2 c where c.ck = o.ck)
  ),
  greedy as (
    select 0::bigint i, array[]::uuid[] used, null::text g_ck, null::uuid g_bt
    union all
    select g.i + 1, case when x.pick is null then g.used else g.used || x.pick end, o.ck, x.pick
    from greedy g join oc o on o.i = g.i + 1
    left join lateral (
      select c.b_id pick from cand2 c
      where c.ck = o.ck and not (c.b_id = any (g.used))
      order by c.other_co, abs(c.b_date - o.c_date), c.b_id limit 1
    ) x on true
  ),
  picked as (select greedy.g_ck ck, greedy.g_bt bt from greedy where greedy.g_ck is not null),
  single as (
    select pk.ck, pk.bt,
      (pk.bt is not null and not exists (
         select 1 from cand2 c2 join picked q on q.ck = c2.ck and q.bt is null
         where c2.b_id = pk.bt)) uncontested
    from picked pk
  ),
  rem as (select o.* from open_chk o where not exists (select 1 from single s where s.ck = o.ck and s.bt is not null)),
  bc_sum as (select b.* from bc b where b.b_checkish and not exists (select 1 from picked q where q.bt = b.b_id)),
  dep as (
    select b.*, row_number() over (order by b.b_date, b.b_id) j
    from bc_sum b
    where exists (select 1 from rem r where r.c_llc = b.b_llc and r.c_amount < b.b_amount
                    and r.c_date between b.b_date - 60 and b.b_date + 30)
  ),
  sg as (
    select 0::bigint j, array[]::text[] used, null::uuid s_bt, null::text[] s_cks
    union all
    select g.j + 1, case when x.cks is null then g.used else g.used || x.cks end, d.b_id, x.cks
    from sg g join dep d on d.j = g.j + 1
    left join lateral (
      with recursive
      cc as (
        select r.ck, r.c_amount, row_number() over (order by abs(r.c_date - d.b_date), r.ck) rn
        from rem r
        where r.c_llc = d.b_llc and r.c_amount > 0 and r.c_amount < d.b_amount
          and r.c_date between d.b_date - 60 and d.b_date + 30
          and not (r.ck = any (g.used))
        order by abs(r.c_date - d.b_date), r.ck
        limit 12
      ),
      ss as (
        select array[cc.ck] cks, cc.c_amount total, cc.rn last_rn, 1 n from cc
        union all
        select ss.cks || cc.ck, ss.total + cc.c_amount, cc.rn, ss.n + 1
        from ss join cc on cc.rn > ss.last_rn
        where ss.n < 5 and ss.total + cc.c_amount <= d.b_amount
      )
      select ss.cks from ss where ss.n >= 2 and ss.total = d.b_amount
      order by ss.n, ss.cks limit 1
    ) x on true
  ),
  sum_ck as (
    select unnest(sg.s_cks) ck, sg.s_bt from sg where sg.s_cks is not null
  ),
  dbl as (
    select distinct a.ck from chk a join chk b on b.ck <> a.ck and b.c_llc = a.c_llc
     and a.c_ref ~ '[0-9]' and b.c_ref ~ '[0-9]'
     and (a.c_ref = b.c_ref
          or ((a.c_ref like b.c_ref || '%' or b.c_ref like a.c_ref || '%')
              and a.c_amount = b.c_amount and abs(a.c_date - b.c_date) <= 45))
  ),
  near as (
    select o.ck, (min(b.b_id::text))::uuid n_bt
    from open_chk o join bc b on b.b_llc = o.c_llc
     and b.b_amount <> o.c_amount and abs(b.b_amount - o.c_amount) <= 1.00
     and b.b_date between o.c_date - 30 and o.c_date + 60
     and not exists (select 1 from picked q where q.bt = b.b_id)
     and not exists (select 1 from sg where sg.s_bt = b.b_id and sg.s_cks is not null)
    group by o.ck
  ),
  feed as (select bt.llc_id f_llc, max(bt.transaction_date) f_max from public.bank_transaction bt group by bt.llc_id),
  graded as (
    select c.*, f.f_max,
      case when s.bt is not null and s.uncontested and not cc.other_co then 'amount_match'
           when s.bt is not null and s.uncontested and cc.other_co then 'other_company'
           when s.bt is not null then 'shares_deposit'
           when sc.ck is not null then 'deposited_with_others'
           when s.ck is not null then 'shares_deposit'
           when coalesce(c.c_no, '') ~* '^(01-|pni|ach|eft)' then 'electronic'
           when exists (select 1 from dbl where dbl.ck = c.ck) then 'possible_double'
           when nr.ck is not null then 'near_amount'
           when f.f_max is not null and c.c_date > f.f_max - 7 then 'too_recent'
           else 'not_found' end g_status,
      coalesce(s.bt, sc.s_bt, nr.n_bt, (select (min(c3.b_id::text))::uuid from cand2 c3 where c3.ck = c.ck)) g_bt
    from open_chk c
    left join single s on s.ck = c.ck
    left join cand2 cc on cc.ck = c.ck and cc.b_id = s.bt
    left join sum_ck sc on sc.ck = c.ck
    left join near nr on nr.ck = c.ck
    left join feed f on f.f_llc = c.c_llc
  )
  select gr.g_status,
    case gr.g_status
      when 'not_found' then 'No untied deposit of this amount in any account from 30 days before to 60 days after the check date.'
      when 'near_amount' then 'An untied deposit in the same company is within $1 of this amount. Check for a typo in the amount.'
      when 'shares_deposit' then 'Another check of the same amount wants the same single deposit, so one of them may not have been deposited.'
      when 'other_company' then 'A deposit of this amount went into another company''s account.'
      when 'deposited_with_others' then 'Likely deposited together with other checks: one untied deposit equals this check plus others. A guess until it is tied.'
      when 'electronic' then 'The number looks like an electronic payment or transfer, not a paper check.'
      when 'possible_double' then 'The same check number was posted more than once. One entry may be a mistake.'
      when 'too_recent' then 'Too recent: the bank data for this company may not include the deposit yet.'
      else 'A deposit of the same amount is not yet tied to this payment.' end,
    gr.c_date, gr.c_amount, gr.c_pni, gr.c_no,
    (select string_agg(distinct nullif(btrim(coalesce(r.first_name, '') || ' ' || coalesce(r.last_name, '')), ''), ' + ')
       from public.resident r where r.id = any (gr.c_res)),
    nullif(btrim(fa.name), ''),
    gr.c_llc, gr.c_rows, gr.c_photo,
    gr.g_bt, bt.transaction_date, bt.llc_id, bt.description,
    gr.f_max, gr.c_ids
  from graded gr
  left join public.facility fa on fa.id = gr.c_fac
  left join public.bank_transaction bt on bt.id = gr.g_bt
  where gr.c_date between v_from and v_to
    and (p_llc is null or gr.c_llc = p_llc)
    and (coalesce(p_include_matches, false) or gr.g_status <> 'amount_match')
  order by gr.c_date, gr.c_amount;
end
$fn$;

revoke all on function public.checks_not_in_bank_report(date, date, text, boolean) from public, anon;
grant execute on function public.checks_not_in_bank_report(date, date, text, boolean) to authenticated, service_role;

comment on function public.checks_not_in_bank_report(date, date, text, boolean) is
  'Read-only: checks posted to the CRM that are not tied to a bank deposit and not cash-not-deposited, '
  'graded not_found / shares_deposit / other_company / deposited_with_others / electronic / possible_double / '
  'near_amount / too_recent / amount_match. Bank-data seats only (can_use_billing_money_tables). Writes nothing.';
