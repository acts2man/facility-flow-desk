-- 1099-MISC rent: count rent paid straight from the company bank accounts.
--
-- Why (read on live 2026-12-24): the 1099 report only read contractor_payment
-- and contractor checks, so its 1099-MISC rent section was empty although ten
-- landlords (vendors with form_1099_type 'misc_rent') were paid about $1.32M
-- in 2026, almost all by WF Direct Pay, and those lines are coded to
-- 510 Rent / Lease in Expense Coding.
--
-- What changes:
--  1. New table form_1099_bank_line_payee: the landlord(s) for a rent line that
--     has no payee on the bank line, or pays two landlords in one transfer.
--     RLS on, no policy, no grant: it changes only by a migration. Six lines
--     are seeded from the Direct Pay detail reports and the check images.
--  2. form_1099_report_rows gets one more source, bank_rent: the 510 part of
--     each 2026 debit whose payee is a misc_rent vendor (or the rows in the
--     table above). It is reported as 1099-MISC rent and shows in the
--     "register" column. A line already stood for by a contractor check is
--     left out. Every other source, the threshold and the W-9 flags are
--     unchanged; the body is otherwise the live body byte for byte
--     (md5 1a425fc8b7427076783fe8382163f231 before this change).
-- Limits: a rent refund (a credit coded 510) is not netted (none in 2026), and
-- a landlord check entered as a contractor check but not matched to its bank
-- line would count twice (none on live; match such checks to the bank line).
-- Nothing in billing, payments or payouts is written.

create table if not exists public.form_1099_bank_line_payee (
  id                  uuid primary key default gen_random_uuid(),
  bank_transaction_id uuid not null references public.bank_transaction(id) on delete cascade,
  vendor_id           uuid not null references public.vendor(id),
  amount              numeric(12,2) not null check (amount > 0),
  note                text not null,
  created_at          timestamptz not null default now(),
  unique (bank_transaction_id, vendor_id)
);
alter table public.form_1099_bank_line_payee enable row level security;
revoke all on table public.form_1099_bank_line_payee from public, anon, authenticated;
comment on table public.form_1099_bank_line_payee is
  'Landlord(s) for a 510-coded rent bank line with no payee or two landlords; read only by form_1099_report_rows(). RLS on, no policy, no client grant: changes by migration only.';

-- Seed: each row only when the bank line exists, is a debit, and its 510 part
-- equals the sum seeded for it (so a recoded line is skipped, not miscounted).
with seed(bt, vendor, amt, note) as (values
  ('e611a55e-2aef-41ac-8b4c-3a359e9337f0'::uuid, '2619e876-b88c-4170-b05e-20be56ef5c45'::uuid, 3500.00, 'Direct Pay 01/08/26 split: rent, landlord ML'),
  ('e611a55e-2aef-41ac-8b4c-3a359e9337f0'::uuid, '064b3d0d-358f-44b9-a0a8-1858fb3528fb'::uuid, 3500.00, 'Direct Pay 01/08/26 split: rent, landlord JC'),
  ('eb62c1b0-ec63-462e-9403-a3ba3446c097'::uuid, '5440f0c9-1056-42eb-ba27-5b2a315282a6'::uuid, 4625.98, 'Check 1076: rent CH11 (check image)'),
  ('672e3a78-5953-404c-98a5-0e96ce2a9509'::uuid, '2619e876-b88c-4170-b05e-20be56ef5c45'::uuid, 25760.00, 'Check 1237: back rent paid 2026 (check image)'),
  ('0127172b-c954-4205-a11c-6a256dacaa25'::uuid, '064b3d0d-358f-44b9-a0a8-1858fb3528fb'::uuid, 5000.00, 'Direct Pay 11/06/26: Carehome 29 rent JC (memo)'),
  ('bd48d2ca-e6d4-4e9e-a5d5-a2ab5f7743da'::uuid, '2619e876-b88c-4170-b05e-20be56ef5c45'::uuid, 5000.00, 'Direct Pay 11/06/26: 7088 Cane Valley rent ML (memo)'),
  ('da3d322e-12aa-45f8-a2ac-e418c01aaea6'::uuid, '036a6013-ba9c-41af-a918-2b6d9e996dd5'::uuid, 3059.00, 'Direct Pay 02/19/26: missing rent (Direct Pay report)')
), ok as (
  select s.bt from (select bt, sum(amt) total from seed group by bt) s
  join public.bank_transaction t on t.id = s.bt and t.direction = 'debit'
  where (select coalesce(sum(a.amount),0) from public.transaction_allocation a
         join public.expense_category c on c.id = a.expense_category_id and c.code = '510'
         where a.bank_transaction_id = s.bt) = s.total
)
insert into public.form_1099_bank_line_payee (bank_transaction_id, vendor_id, amount, note)
select s.bt, s.vendor, s.amt, s.note from seed s join ok on ok.bt = s.bt
join public.vendor v on v.id = s.vendor
on conflict (bank_transaction_id, vendor_id) do nothing;

CREATE OR REPLACE FUNCTION public.form_1099_report_rows(p_tax_year int)
RETURNS TABLE (
  form_type                 text,     -- effective form: 'nec' | 'misc_rent' | 'none'
  vendor_id                 uuid,
  staff_id                  uuid,
  payee_name                text,
  payee_type                text,
  form_1099_type            text,     -- as stored on the vendor; NULL = not set yet
  form_type_defaulted       boolean,  -- some register money used the 'nec' default because the vendor has no type
  ledger_total              numeric,  -- from contractor_payment
  register_total            numeric,  -- from contractor checks with no ledger row
  total                     numeric,
  payment_count             bigint,
  register_suppressed_count bigint,   -- contractor checks dropped as duplicates of an unlinked ledger row (see below)
  register_suppressed_total numeric,
  by_llc                    jsonb,    -- [{llc_id, llc_name, total}] — the per-issuer split
  threshold                 numeric,
  meets_threshold           boolean,
  has_w9                    boolean,
  w9_missing                boolean,
  w9_received_at            date,
  tax_id_type               text,
  tax_id_last4              text
)
LANGUAGE plpgsql STABLE SECURITY DEFINER
SET search_path TO 'public', 'pg_temp'
AS $$
BEGIN
  RETURN QUERY
  WITH ledger AS (
    -- The 1099 ledger. Always NEC: these are payments to workers.
    SELECT
      COALESCE(cp.vendor_id, sv.id)  AS vendor_id,
      cp.staff_id,
      cp.llc_id,
      -- What the worker was paid before any loan / advance installment was
      -- taken out (2026-12-22). Not cp.gross: gross is days x rate and misses
      -- extra pay added at payout time; net alone leaves out the loan money.
      cp.net_amount + COALESCE(cp.loan_deduction, 0) AS amount,
      'nec'::text                    AS form_type,
      false                          AS defaulted,
      true                           AS is_ledger
    FROM public.contractor_payment cp
    LEFT JOIN LATERAL (
      SELECT v.id FROM public.vendor v
      WHERE cp.vendor_id IS NULL AND v.staff_id = cp.staff_id
      ORDER BY (v.is_active IS DISTINCT FROM false) DESC, v.created_at
      LIMIT 1
    ) sv ON true
    WHERE cp.status <> 'voided'
      AND cp.taxable_1099 = true
      AND EXTRACT(YEAR FROM cp.pay_date) = p_tax_year
  ),
  register_candidates AS (
    -- Contractor checks no ledger row is LINKED to (contractor_payment.check_register_id).
    SELECT
      cr.id,
      cr.vendor_id,
      v.staff_id                            AS vendor_staff_id,
      cr.llc_id,
      cr.amount,
      cr.check_date,
      COALESCE(v.form_1099_type, 'nec')     AS form_type,
      (v.form_1099_type IS NULL)            AS defaulted,
      -- Position among same-payee / same-day / same-amount checks, so one
      -- unlinked ledger row can cancel at most ONE of them.
      ROW_NUMBER() OVER (
        PARTITION BY cr.vendor_id, cr.check_date, cr.amount
        ORDER BY cr.created_at, cr.id
      )                                     AS dup_rank
    FROM public.check_register cr
    LEFT JOIN public.vendor v ON v.id = cr.vendor_id
    WHERE cr.check_type = 'contractor'
      AND cr.status <> 'void'
      AND EXTRACT(YEAR FROM cr.check_date) = p_tax_year
      AND NOT EXISTS (
        SELECT 1 FROM public.contractor_payment cp WHERE cp.check_register_id = cr.id
      )
  ),
  unlinked_ledger_matches AS (
    -- UNLINKED, non-voided ledger rows that look like the same money as a
    -- candidate check: same payee (vendor, or the vendor's staff), same day,
    -- same amount. The disbursement backfill wrote ledger rows without
    -- check_register_id; hand-typed register rows for the same payout would
    -- otherwise count twice. Counted per (payee, day, amount) so N ledger rows
    -- cancel at most N checks, never one row cancelling several.
    SELECT rc.vendor_id, rc.check_date, rc.amount, COUNT(DISTINCT cp.id) AS n
    FROM (SELECT DISTINCT c.vendor_id, c.vendor_staff_id, c.check_date, c.amount
            FROM register_candidates c WHERE c.vendor_id IS NOT NULL) rc
    JOIN public.contractor_payment cp
      ON cp.check_register_id IS NULL
     AND cp.status <> 'voided'
     AND cp.pay_date = rc.check_date
     AND cp.net_amount = rc.amount
     AND (cp.vendor_id = rc.vendor_id
          OR (rc.vendor_staff_id IS NOT NULL AND cp.staff_id = rc.vendor_staff_id))
    GROUP BY 1, 2, 3
  ),
  register_marked AS (
    SELECT c.*, (c.dup_rank <= COALESCE(m.n, 0)) AS suppressed
    FROM register_candidates c
    LEFT JOIN unlinked_ledger_matches m
      ON m.vendor_id = c.vendor_id AND m.check_date = c.check_date AND m.amount = c.amount
  ),
  register AS (
    SELECT rm.vendor_id, NULL::uuid AS staff_id, rm.llc_id, rm.amount, rm.form_type, rm.defaulted, false AS is_ledger
    FROM register_marked rm
    WHERE NOT rm.suppressed
  ),
  suppressed AS (
    SELECT rm.form_type, rm.vendor_id::text AS payee_key, rm.vendor_id,
           COUNT(*) AS suppressed_count, SUM(rm.amount) AS suppressed_total
    FROM register_marked rm
    WHERE rm.suppressed
    GROUP BY 1, 2, 3
  ),
  bank_rent_lines AS (
    -- Rent paid straight from a company bank account (WF Direct Pay, checks,
    -- bill pay) and coded in Expense Coding to 510 Rent / Lease (2026-12-24).
    -- Only the 510 part of a line counts. A line a contractor check in the
    -- register already stands for is left out, so it is never counted twice.
    SELECT t.id, t.payee_vendor_id, ba.llc_id, SUM(a.amount) AS rent_amount
    FROM public.bank_transaction t
    JOIN public.bank_account ba            ON ba.id = t.bank_account_id
    JOIN public.transaction_allocation a   ON a.bank_transaction_id = t.id
    JOIN public.expense_category c         ON c.id = a.expense_category_id AND c.code = '510'
    WHERE t.direction = 'debit'
      AND EXTRACT(YEAR FROM t.transaction_date) = p_tax_year
      AND NOT EXISTS (
        SELECT 1 FROM public.check_register cr
        WHERE cr.matched_bank_transaction_id = t.id
          AND cr.check_type = 'contractor' AND cr.status <> 'void'
      )
    GROUP BY t.id, t.payee_vendor_id, ba.llc_id
  ),
  bank_rent AS (
    -- One landlord on the line: its payee, when that vendor is set up for
    -- 1099-MISC rent. A line listed in form_1099_bank_line_payee (no payee on
    -- the bank line, or two landlords paid in one transfer) counts by those
    -- rows instead, never also by its payee.
    SELECT bl.payee_vendor_id AS vendor_id, NULL::uuid AS staff_id, bl.llc_id,
           bl.rent_amount AS amount, 'misc_rent'::text AS form_type,
           false AS defaulted, false AS is_ledger
    FROM bank_rent_lines bl
    JOIN public.vendor v ON v.id = bl.payee_vendor_id AND v.form_1099_type = 'misc_rent'
    WHERE NOT EXISTS (SELECT 1 FROM public.form_1099_bank_line_payee s
                      WHERE s.bank_transaction_id = bl.id)
    UNION ALL
    -- Counted only while the listed amounts still add up to the line's 510
    -- part, so a line later recoded away from rent is never overstated.
    SELECT s.vendor_id, NULL::uuid, bl.llc_id, s.amount, 'misc_rent'::text, false, false
    FROM public.form_1099_bank_line_payee s
    JOIN bank_rent_lines bl ON bl.id = s.bank_transaction_id
    WHERE (SELECT SUM(s2.amount) FROM public.form_1099_bank_line_payee s2
           WHERE s2.bank_transaction_id = bl.id) = bl.rent_amount
  ),
  rows_all AS (
    SELECT * FROM ledger
    UNION ALL
    SELECT * FROM register
    UNION ALL
    SELECT * FROM bank_rent
  ),
  keyed AS (
    SELECT
      r.*,
      COALESCE(r.vendor_id::text, 'staff:' || r.staff_id::text, 'unlinked') AS payee_key
    FROM rows_all r
  ),
  per_llc AS (
    SELECT k.form_type, k.payee_key, k.llc_id, SUM(k.amount) AS llc_total
    FROM keyed k
    GROUP BY 1, 2, 3
  ),
  per_payee_money AS (
    SELECT
      k.form_type,
      k.payee_key,
      MAX(k.vendor_id::text)::uuid                                   AS vendor_id,
      MAX(k.staff_id::text)::uuid                                    AS staff_id,
      BOOL_OR(k.defaulted)                                           AS form_type_defaulted,
      COALESCE(SUM(k.amount) FILTER (WHERE k.is_ledger), 0)          AS ledger_total,
      COALESCE(SUM(k.amount) FILTER (WHERE NOT k.is_ledger), 0)      AS register_total,
      SUM(k.amount)                                                  AS total,
      COUNT(*)                                                       AS payment_count
    FROM keyed k
    GROUP BY 1, 2
  ),
  per_payee AS (
    -- FULL join so a payee whose only register money under a form type was
    -- suppressed still gets a (zero-total) row that says so.
    SELECT
      COALESCE(pm.form_type, sp.form_type)                 AS form_type,
      COALESCE(pm.payee_key, sp.payee_key)                 AS payee_key,
      COALESCE(pm.vendor_id, sp.vendor_id)                 AS vendor_id,
      pm.staff_id,
      COALESCE(pm.form_type_defaulted, false)              AS form_type_defaulted,
      COALESCE(pm.ledger_total, 0)                         AS ledger_total,
      COALESCE(pm.register_total, 0)                       AS register_total,
      COALESCE(pm.total, 0)                                AS total,
      COALESCE(pm.payment_count, 0)                        AS payment_count,
      COALESCE(sp.suppressed_count, 0)                     AS register_suppressed_count,
      COALESCE(sp.suppressed_total, 0)                     AS register_suppressed_total
    FROM per_payee_money pm
    FULL OUTER JOIN suppressed sp
      ON sp.form_type = pm.form_type AND sp.payee_key = pm.payee_key
  )
  SELECT
    p.form_type,
    p.vendor_id,
    COALESCE(p.staff_id, v.staff_id)                                 AS staff_id,
    COALESCE(
      NULLIF(v.display_name, ''), NULLIF(v.name, ''),
      NULLIF(TRIM(COALESCE(s.first_name, '') || ' ' || COALESCE(s.last_name, '')), ''),
      'Unlinked payee'
    )                                                                AS payee_name,
    v.payee_type,
    v.form_1099_type,
    p.form_type_defaulted,
    p.ledger_total,
    p.register_total,
    p.total,
    p.payment_count,
    p.register_suppressed_count,
    p.register_suppressed_total,
    (
      SELECT COALESCE(jsonb_agg(
               jsonb_build_object('llc_id', pl.llc_id, 'llc_name', l.name, 'total', pl.llc_total)
               ORDER BY pl.llc_total DESC, pl.llc_id), '[]'::jsonb)
      FROM per_llc pl
      LEFT JOIN public.llc l ON l.llc_id = pl.llc_id
      WHERE pl.form_type = p.form_type AND pl.payee_key = p.payee_key
    )                                                                AS by_llc,
    public.form_1099_threshold(p_tax_year)                           AS threshold,
    (p.total >= public.form_1099_threshold(p_tax_year))              AS meets_threshold,
    (v.w9_url IS NOT NULL AND v.w9_url <> '')                        AS has_w9,
    (v.id IS NULL OR v.w9_url IS NULL OR v.w9_url = '')              AS w9_missing,
    v.w9_received_at,
    v.tax_id_type,
    v.tax_id_last4
  FROM per_payee p
  LEFT JOIN public.vendor v ON v.id = p.vendor_id
  LEFT JOIN public.staff  s ON s.id = COALESCE(p.staff_id, v.staff_id)
  ORDER BY p.form_type, p.total DESC, 4;
END;
$$;

revoke all on function public.form_1099_report_rows(integer) from public, anon;
