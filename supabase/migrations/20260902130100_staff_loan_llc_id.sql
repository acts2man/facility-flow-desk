-- The lending company on a worker advance.
--
-- ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
-- staff_payroll_adjustment has carried llc_id since it was created, and all 25
-- rows are populated. staff_loan never had the column at all. The lending
-- company survives only as free text in a note — Pene Rokovada's loan says
-- "advanced by check on 08/27/26 from Legacy Senior Care LLC" and nothing
-- machine-readable says the same thing.
--
-- The consequence is that a repayment is taken out of whichever LLC happened to
-- give that caregiver the most days in the period. Legacy Senior Care's money
-- comes back to Vita Bella. That is wrong per entity and wrong on the 1099.
--
-- The column matches staff_payroll_adjustment.llc_id's shape exactly: plain
-- text holding an llc.llc_id code, with no foreign key (that table has none
-- either). It is NULLABLE here because the four existing loans genuinely do not
-- have a known lending company in structured form.
--
-- NO VALUES ARE GUESSED. The four existing loans keep llc_id NULL. Reading a
-- company name out of a free-text note and writing it into a financial
-- attribution column is exactly the kind of confident wrong answer that puts a
-- repayment on the wrong 1099. The payout screens surface these rows as
-- "lending company not set" so a human sets them.

ALTER TABLE public.staff_loan
  ADD COLUMN IF NOT EXISTS llc_id text;

COMMENT ON COLUMN public.staff_loan.llc_id IS
  'The LLC that advanced the money (an llc.llc_id code), so the repayment comes '
  'out of that LLC''s payout and lands on that LLC''s 1099. Same shape as '
  'staff_payroll_adjustment.llc_id: plain text, no FK. NULL means the lending '
  'company has not been recorded — the four pre-existing loans are all NULL and '
  'were deliberately NOT guessed from their free-text notes. A NULL keeps the '
  'old behaviour (the installment attaches to the LLC that gave the worker the '
  'most days) and is flagged to the UI via get_period_payout_preview.llc_unassigned.';

-- The payout preview joins loans to the period's rows by (staff_id, llc_id).
CREATE INDEX IF NOT EXISTS idx_staff_loan_staff_llc
  ON public.staff_loan(staff_id, llc_id);

NOTIFY pgrst, 'reload schema';
