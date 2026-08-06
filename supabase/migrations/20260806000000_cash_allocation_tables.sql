-- Cash allocation: split a cash-not-deposited payment across recipients.
--
-- accounting_payment.cash_taken_by answers CUSTODY (who physically took the
-- cash). It does NOT answer ALLOCATION (whose owner-draw / 1099 bucket the
-- money lands in) — one person can take the cash for a split that pays two
-- people. These two tables separate the concerns.
--
--   cash_allocation_rule  — the standing split (currently Mark 50 / Javier 50)
--   payment_allocation    — the materialised split for one payment
--
-- payout_class A/B is the reporting bucket: A = the existing disbursement
-- ledger (regular staff payouts), B = these cash allocations.

CREATE TABLE IF NOT EXISTS public.cash_allocation_rule (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_name     text NOT NULL,
  recipient_staff_id uuid NULL REFERENCES public.staff(id),
  pct                numeric(5,2) NOT NULL CHECK (pct > 0 AND pct <= 100),
  payout_type        text NOT NULL CHECK (payout_type IN ('owner_draw','1099')),
  payout_class       text NOT NULL DEFAULT 'B' CHECK (payout_class IN ('A','B')),
  sort_order         int NOT NULL DEFAULT 0,
  active             boolean NOT NULL DEFAULT true,
  -- CLAUDE.md §3.10: calendar dates are derived in Pacific Time, never from a
  -- UTC now(). A rule created at 5pm PT must be effective TODAY, not tomorrow.
  effective_from     date NOT NULL DEFAULT (now() AT TIME ZONE 'America/Los_Angeles')::date,
  effective_to       date NULL,
  created_at         timestamptz DEFAULT now()
);

COMMENT ON TABLE public.cash_allocation_rule IS
  'Standing percentage split applied to cash-not-deposited payments. Read by apply_cash_allocation(); active rows whose effective window covers today must sum to exactly 100 pct.';

-- The rule lookup is always "active rows covering today, in sort_order".
CREATE INDEX IF NOT EXISTS cash_allocation_rule_active_idx
  ON public.cash_allocation_rule (sort_order)
  WHERE active = true;

CREATE TABLE IF NOT EXISTS public.payment_allocation (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_id         uuid NOT NULL REFERENCES public.accounting_payment(id) ON DELETE CASCADE,
  recipient_name     text NOT NULL,
  recipient_staff_id uuid NULL,
  amount             numeric(12,2) NOT NULL,
  pct                numeric(5,2),
  payout_type        text NOT NULL CHECK (payout_type IN ('owner_draw','1099')),
  payout_class       text NOT NULL CHECK (payout_class IN ('A','B')),
  source             text NOT NULL DEFAULT 'auto' CHECK (source IN ('auto','manual')),
  rule_id            uuid NULL REFERENCES public.cash_allocation_rule(id),
  created_at         timestamptz DEFAULT now(),
  created_by         uuid NULL,
  UNIQUE (payment_id, recipient_name)
);

COMMENT ON TABLE public.payment_allocation IS
  'Materialised recipient split for one accounting_payment. source=auto rows are owned by apply_cash_allocation() and rebuilt freely; source=manual rows are user-authored and freeze auto-recompute for that payment.';

CREATE INDEX IF NOT EXISTS payment_allocation_payment_idx
  ON public.payment_allocation (payment_id);
CREATE INDEX IF NOT EXISTS payment_allocation_recipient_idx
  ON public.payment_allocation (recipient_name);

-- RLS matches the rest of the finance tables (single authenticated_all policy);
-- page-level gating is done in src/lib/permissions.js.
ALTER TABLE public.cash_allocation_rule ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_allocation   ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS authenticated_all ON public.cash_allocation_rule;
CREATE POLICY authenticated_all ON public.cash_allocation_rule
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

DROP POLICY IF EXISTS authenticated_all ON public.payment_allocation;
CREATE POLICY authenticated_all ON public.payment_allocation
  FOR ALL TO authenticated USING (true) WITH CHECK (true);

-- Seed the current standing split. Idempotent: only inserts when the recipient
-- has no rule row yet, so re-running never duplicates or resets a live rule.
INSERT INTO public.cash_allocation_rule (recipient_name, pct, payout_type, payout_class, sort_order, active)
SELECT 'Mark LaBella', 50.00, 'owner_draw', 'B', 1, true
WHERE NOT EXISTS (SELECT 1 FROM public.cash_allocation_rule WHERE recipient_name = 'Mark LaBella');

INSERT INTO public.cash_allocation_rule (recipient_name, pct, payout_type, payout_class, sort_order, active)
SELECT 'Javier Castro', 50.00, '1099', 'B', 2, true
WHERE NOT EXISTS (SELECT 1 FROM public.cash_allocation_rule WHERE recipient_name = 'Javier Castro');

-- disbursement_entry.payout_class — added WITHOUT a default so the backfill is
-- a real, observable UPDATE (a DEFAULT on ADD COLUMN would silently fill every
-- existing row and there would be nothing to dry-run). The DEFAULT and CHECK
-- are added in the follow-up migration, after the backfill is verified.
ALTER TABLE public.disbursement_entry
  ADD COLUMN IF NOT EXISTS payout_class text;
