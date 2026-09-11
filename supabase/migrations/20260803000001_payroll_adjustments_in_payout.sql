-- ============================================================================
-- Payroll adjustments actually reach the payout (additive, idempotent)
--
-- APPLY THIS MANUALLY. Postgres functions/columns are NOT auto-applied from the
-- repo. Run this whole file in the Supabase SQL editor (project ntkmjjfjlipdqxkykrtw).
-- It is additive and idempotent — safe to re-run. Mirrors the manual-apply
-- convention of 20260727000000_timecard_double_shift_pay.sql.
--
-- ── WHY ─────────────────────────────────────────────────────────────────────
-- public.staff_payroll_adjustment has held real money for months and
-- generate_disbursement_batch has NEVER read it. Every adjustment was applied by
-- hand outside the system. Five are still outstanding, three of them from the
-- 07/11–07/24 period that already closed.
--
-- Confusingly, get_period_payout_preview() DOES read the table — so the preview
-- screen has been showing a net that the batch never produced. That divergence is
-- what forced the manual work. This migration makes the batch the source of truth
-- and re-points the preview at the SAME matching rule.
--
-- ── GROSS AND NET ARE DIFFERENT NUMBERS (the whole point) ───────────────────
--   gross_disbursement  = rate x days.  UNCHANGED, forever.  It is what the
--                         contractor EARNED and it is what goes on their 1099.
--                         A deduction NEVER reduces it.
--   net_disbursement    = gross + sum(adjustments).  NEW.  It is what the check
--                         is written for.
--
-- A deduction recovers money SSC advanced on the contractor's behalf (a Lyft
-- ride, a TB test, a CPR card). The contractor still EARNED the full gross; they
-- simply owe part of it back. If a deduction reduced gross, every affected 1099
-- would be understated and SSC would be under-reporting contractor income to the
-- IRS. Hence two columns, not one.
--
-- Which column each consumer must use:
--   1099 / annual earnings  (StaffDetail "Payout History", any 1099 export)  -> gross_disbursement
--   the amount to actually pay (check register, payout preview, disbursement)  -> net_disbursement
--
-- ── MATCHING RULE ───────────────────────────────────────────────────────────
-- An adjustment lands on a batch entry when ALL of:
--     applied = false
--     staff_id  = entry.staff_id
--     llc_id    = entry.llc_id        (the ENTRY's llc, not the batch's — a batch
--                                      run with p_llc_id = NULL spans LLCs)
--     period_start <= batch period_end
--
-- Note what is deliberately ABSENT: there is no `period_end >= batch period_start`
-- half. That asymmetry IS the roll-forward. An unapplied adjustment whose period
-- has already closed keeps qualifying for every later batch at that LLC until it
-- is taken — nobody has to re-date it. Three live rows need exactly this (they
-- are dated 07/11–07/24 and the period is long shut).
-- The converse also holds: a FUTURE-dated adjustment (period_start after the
-- batch's period_end) is correctly NOT taken early. Row
-- 23aac381 (Eparama, -45.00, period_start 2026-08-08) depends on this.
--
-- NULL llc_id never matches (SQL NULL comparison), so an un-backfilled row is
-- silently skipped rather than mis-applied. After the NOT NULL in section 6 that
-- state becomes unreachable.
--
-- HEADS UP ON THE BACKFILL: SIX rows carry llc_id IS NULL, not three. Three are
-- the outstanding ones everybody is thinking about (Shanice -26.96, Torika -11.95,
-- Donnovan -14.97, all 07/11-07/24); the other three are already applied = true
-- and historical (Eparama -350 and -15, Atelaite +100). The NOT NULL in section 6
-- needs ALL SIX set or it skips. Only the three unapplied ones affect payouts —
-- the applied three just need a value for the constraint to take. See section 6.
--
-- ── ONE ADJUSTMENT, ONE ENTRY ───────────────────────────────────────────────
-- A worker can hold several entries in one batch (two homes under the same LLC,
-- or a daily entry and a monthly entry). PASS 3 picks ONE anchor entry per
-- (staff_id, llc_id) — highest gross, ties broken by emit order — and applies the
-- whole adjustment sum there. Every other entry keeps adjustments_total = 0 and
-- net = gross. An adjustment can therefore never be counted twice inside a batch,
-- and `applied = true` stops it being counted twice across batches.
--
-- ── NEGATIVE NET IS PRESERVED, NOT CLAMPED ──────────────────────────────────
-- If deductions exceed gross the entry's net goes negative. That is deliberate:
-- clamping to zero would silently erase the remaining debt, which is precisely
-- the trap row 23aac381 documents ("that row was already negative"). The return
-- payload carries a `negative_net_entries` list so whoever cuts the checks sees
-- them and can carry the balance forward instead of losing it.
--
-- ── WHAT IS NOT TOUCHED ─────────────────────────────────────────────────────
--   * Pay-rate resolution stays COALESCE(sra.pay_rate, s.pay_rate). Verbatim.
--   * Day counting stays sum(coalesce(t.pay_days, 1.0)) — double shift is a rate
--     multiplier on the timecard and has nothing to do with this table.
--   * PASS 1 and PASS 2 gross arithmetic is byte-identical to today.
--   * The billing/invoice engine, the stagger trigger and the grace trigger are
--     not referenced.
-- ============================================================================


-- ── 1. Money columns on disbursement_entry ──────────────────────────────────
-- gross_disbursement already exists and does NOT change. These are additive.
ALTER TABLE public.disbursement_entry
  ADD COLUMN IF NOT EXISTS adjustments_total numeric NOT NULL DEFAULT 0;

ALTER TABLE public.disbursement_entry
  ADD COLUMN IF NOT EXISTS net_disbursement numeric NOT NULL DEFAULT 0;

-- Backfill history. No adjustment has ever been applied by the calc, so for every
-- row already on file net == gross by definition. Restricted to rows still at the
-- 0 default so re-running cannot stomp a real computed net.
UPDATE public.disbursement_entry
   SET net_disbursement = gross_disbursement
 WHERE net_disbursement = 0
   AND gross_disbursement <> 0;


-- ── 2. Money columns on disbursement_batch ──────────────────────────────────
ALTER TABLE public.disbursement_batch
  ADD COLUMN IF NOT EXISTS total_adjustments numeric NOT NULL DEFAULT 0;

ALTER TABLE public.disbursement_batch
  ADD COLUMN IF NOT EXISTS total_net numeric NOT NULL DEFAULT 0;

UPDATE public.disbursement_batch
   SET total_net = total_gross
 WHERE total_net = 0
   AND total_gross <> 0;


-- ── 3. Traceability on staff_payroll_adjustment ─────────────────────────────
-- Which batch consumed this adjustment, and when. Without these, un-applying an
-- adjustment after a draft batch is discarded is guesswork; with them it is the
-- one-line rollback at the bottom of this file.
ALTER TABLE public.staff_payroll_adjustment
  ADD COLUMN IF NOT EXISTS applied_batch_id uuid;

ALTER TABLE public.staff_payroll_adjustment
  ADD COLUMN IF NOT EXISTS applied_at timestamptz;

DO $fix$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'staff_payroll_adjustment_applied_batch_id_fkey'
       AND conrelid = 'public.staff_payroll_adjustment'::regclass
  ) THEN
    ALTER TABLE public.staff_payroll_adjustment
      ADD CONSTRAINT staff_payroll_adjustment_applied_batch_id_fkey
      FOREIGN KEY (applied_batch_id) REFERENCES public.disbursement_batch(id) ON DELETE SET NULL;
  END IF;
END $fix$;


-- ── 4. taxable_1099 is DERIVED — no human, and no UI, may set it ────────────
-- Rule:  addition -> true    deduction -> false    reimbursement -> false
--
-- Additions are contractor income and belong on the 1099. Deductions recover
-- money SSC already advanced (not income). Reimbursements repay a documented
-- business expense (not income either).
--
-- WHY A TRIGGER + CHECK RATHER THAN A GENERATED COLUMN:
-- A STORED generated column would be the strongest guarantee, but Postgres cannot
-- convert an existing column into one — it would mean dropping and re-adding the
-- column on a live money table, which is not additive. Worse, an INSERT that
-- mentions a generated column ERRORS rather than being corrected, so every
-- existing writer would break.
-- The trigger NORMALISES (callers may omit the column, or send it wrong, and get
-- the right answer). The CHECK is the actual un-bypassable guarantee — it holds
-- for direct SQL, for psql, for the Supabase table editor, and even for a session
-- that has disabled triggers. Together they are equivalent in strength to a
-- generated column while staying purely additive.
--
-- All 9 rows on file already satisfy the rule, so the CHECK validates immediately.
CREATE OR REPLACE FUNCTION public.spa_derive_taxable_1099()
RETURNS trigger
LANGUAGE plpgsql
AS $fix$
begin
  new.taxable_1099 := (new.adjustment_type = 'addition');
  return new;
end $fix$;

DROP TRIGGER IF EXISTS trg_spa_derive_taxable_1099 ON public.staff_payroll_adjustment;
CREATE TRIGGER trg_spa_derive_taxable_1099
  BEFORE INSERT OR UPDATE ON public.staff_payroll_adjustment
  FOR EACH ROW EXECUTE FUNCTION public.spa_derive_taxable_1099();

-- Defence in depth: the old default was `true`, which is wrong for the two most
-- common types. The trigger always wins (defaults are applied before BEFORE
-- triggers fire), but leaving a wrong default in place is a trap for anyone
-- reading the schema.
ALTER TABLE public.staff_payroll_adjustment ALTER COLUMN taxable_1099 SET DEFAULT false;

DO $fix$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'staff_payroll_adjustment_taxable_1099_derived'
       AND conrelid = 'public.staff_payroll_adjustment'::regclass
  ) THEN
    ALTER TABLE public.staff_payroll_adjustment
      ADD CONSTRAINT staff_payroll_adjustment_taxable_1099_derived
      CHECK (taxable_1099 = (adjustment_type = 'addition'));
  END IF;
END $fix$;


-- ── 5. Lookup index for the PASS 3 probe ────────────────────────────────────
-- PASS 3 probes once per (staff_id, llc_id) anchor. Partial on applied = false
-- because that is the only slice it ever reads, and the slice stays tiny.
CREATE INDEX IF NOT EXISTS idx_spa_unapplied_lookup
  ON public.staff_payroll_adjustment (staff_id, llc_id, period_start)
  WHERE applied = false;


-- ── 6. llc_id becomes REQUIRED ──────────────────────────────────────────────
-- An adjustment with no LLC can never be matched to an entry, so it can never be
-- taken — it just rots.
--
-- SIX rows are currently NULL, not three. Listing them:
--
--   UNAPPLIED (these are the ones that affect a payout — pin each to the LLC the
--   worker actually works, or the adjustment stays unmatchable):
--     a4cad5cb  Shanice Downer          -26.96   07/11-07/24   scheduled at LLC-0001, LLC-0006
--     42cf09e3  Torika Cowa             -11.95   07/11-07/24   scheduled at LLC-0004, LLC-0009
--     2e7f213b  Donnovan Williams Sr    -14.97   07/11-07/24   scheduled at LLC-0001, LLC-0006, LLC-0010
--
--   ALREADY APPLIED (historical; they change no payout, they just need any
--   correct value so the constraint can take):
--     17901d1a  Eparama Musuvanua      -350.00   07/11-07/24
--     1487d0b1  Eparama Musuvanua       -15.00   07/11-07/24
--     086b3b46  Atelaite Peti          +100.00   07/11-07/24
--
-- This block REPORTS and SKIPS rather than failing the migration, so a missed
-- backfill does not roll back sections 1-5 and 7-8. Fix the rows, re-run the file.
-- Verified: with all six set, the guard applies the NOT NULL cleanly.
DO $fix$
DECLARE v_nulls integer;
BEGIN
  SELECT count(*) INTO v_nulls FROM public.staff_payroll_adjustment WHERE llc_id IS NULL;

  IF v_nulls > 0 THEN
    RAISE WARNING '[SKIPPED] staff_payroll_adjustment.llc_id NOT NULL was NOT applied: % row(s) are still NULL. Backfill them and re-run this migration. Those rows will NOT be picked up by any batch until they have an llc_id.', v_nulls;
  ELSIF EXISTS (
    SELECT 1 FROM information_schema.columns
     WHERE table_schema = 'public' AND table_name = 'staff_payroll_adjustment'
       AND column_name = 'llc_id' AND is_nullable = 'NO'
  ) THEN
    RAISE NOTICE 'staff_payroll_adjustment.llc_id is already NOT NULL — nothing to do.';
  ELSE
    ALTER TABLE public.staff_payroll_adjustment ALTER COLUMN llc_id SET NOT NULL;
    RAISE NOTICE 'staff_payroll_adjustment.llc_id is now NOT NULL.';
  END IF;
END $fix$;


-- ── 7. THE CALC ─────────────────────────────────────────────────────────────
-- PASS 1 (daily) and PASS 2 (monthly) are preserved verbatim except that each now
-- captures the id of the row it inserted and records itself in v_rows. Gross
-- arithmetic, the rate COALESCE, the daily-type guard, the p_llc_id filter, the
-- p_mark_paid timecard flip and the return shape are unchanged.
--
-- PASS 3 is new: it is the only place adjustments are read or written.
--
-- WHEN AN ADJUSTMENT IS MARKED applied = true:
-- exactly when it is written onto a PERSISTED entry, i.e. when p_dry_run = false.
-- Entry and adjustment move together and can never disagree — if a real entry
-- carries the deduction in its net, the adjustment is spent. A dry run reads the
-- table and reports what WOULD happen, and writes nothing at all: no batch, no
-- entry, no applied flag, no applied_at.
-- If a draft batch is later discarded, use the rollback at the bottom of this file
-- to hand the adjustments back — applied_batch_id makes that exact.
CREATE OR REPLACE FUNCTION public.generate_disbursement_batch(p_period_start date, p_period_end date, p_llc_id text DEFAULT NULL::text, p_mark_paid boolean DEFAULT false, p_dry_run boolean DEFAULT true)
 RETURNS jsonb
 LANGUAGE plpgsql
AS $fix$
declare
  v_batch_id uuid; rec record; arec record;
  v_rate numeric; v_type text; v_llc text; v_facname text; v_name text;
  v_gross numeric; v_factor numeric;
  v_total numeric := 0; v_count int := 0; v_entries jsonb := '[]'::jsonb;
  -- adjustment plumbing (new)
  v_seq int := 0; v_entry_id uuid;
  v_adj_sum numeric; v_adj_ids uuid[]; v_adj_lines jsonb;
  v_adj_total numeric := 0; v_applied int := 0;
begin
  if p_period_start is null or p_period_end is null or p_period_start > p_period_end then
    return jsonb_build_object('ok',false,'error','invalid period');
  end if;

  if not p_dry_run then
    insert into disbursement_batch (period_start, period_end, llc_id, status)
    values (p_period_start, p_period_end, p_llc_id, 'draft') returning id into v_batch_id;
  end if;

  -- ── PASS 1: daily-rate, from approved timecards ───────────────────────────
  for rec in
    select t.staff_id, t.facility_id, sum(coalesce(t.pay_days, 1.0))::numeric as days
    from timecard t
    where t.status='approved' and t.is_time_off=false and coalesce(t.pay_code,'regular')='regular'
      and t.work_date between p_period_start and p_period_end
    group by t.staff_id, t.facility_id
  loop
    select coalesce(sra.pay_rate, s.pay_rate), coalesce(sra.pay_rate_type, s.pay_rate_type),
           s.first_name||' '||s.last_name
      into v_rate, v_type, v_name
    from staff s
    left join staff_role_assignment sra on sra.staff_id=s.id and sra.facility_id=rec.facility_id
    where s.id = rec.staff_id;

    if coalesce(v_type,'daily') <> 'daily' then continue; end if;

    select f.llc_id, f.name into v_llc, v_facname from facility f where f.id = rec.facility_id;
    if p_llc_id is not null and coalesce(v_llc,'') <> p_llc_id then continue; end if;

    -- GROSS: rate x days. Untouched by any adjustment. This is the 1099 number.
    v_gross := round(coalesce(v_rate,0) * rec.days, 2);
    v_total := v_total + v_gross; v_count := v_count + 1;
    v_seq := v_seq + 1; v_entry_id := null;

    if not p_dry_run then
      insert into disbursement_entry (batch_id, staff_id, facility_id, llc_id, staff_name, pay_basis, rate, days_worked, gross_disbursement, adjustments_total, net_disbursement)
      values (v_batch_id, rec.staff_id, rec.facility_id, v_llc, v_name, 'daily', v_rate, rec.days, v_gross, 0, v_gross)
      returning id into v_entry_id;
      if p_mark_paid then
        update timecard set status='paid', disbursement_batch_id=v_batch_id
        where staff_id=rec.staff_id and facility_id=rec.facility_id and status='approved'
          and is_time_off=false and coalesce(pay_code,'regular')='regular'
          and work_date between p_period_start and p_period_end;
      end if;
    end if;
    -- net seeded to gross; PASS 3 overwrites it on the anchor row only.
    v_entries := v_entries || jsonb_build_object('seq',v_seq,'entry_id',v_entry_id,
      'staff_id',rec.staff_id,'staff',v_name,'facility',v_facname,'llc',v_llc,
      'basis','daily','rate',v_rate,'days',rec.days,'gross',v_gross,
      'adjustments',0,'adjustment_lines','[]'::jsonb,'net',v_gross);
  end loop;

  -- ── PASS 2: monthly-rate, from the primary active assignment ──────────────
  for rec in
    select s.id as staff_id, s.first_name||' '||s.last_name as name, s.pay_frequency,
           sra.facility_id, coalesce(sra.pay_rate, s.pay_rate) as rate
    from staff s
    join staff_role_assignment sra on sra.staff_id=s.id and sra.is_primary and sra.status='active'
    where s.status='active' and coalesce(sra.pay_rate_type, s.pay_rate_type) = 'monthly'
  loop
    select f.llc_id, f.name into v_llc, v_facname from facility f where f.id = rec.facility_id;
    if p_llc_id is not null and coalesce(v_llc,'') <> p_llc_id then continue; end if;

    v_factor := case rec.pay_frequency when 'semimonthly' then 0.5 when 'biweekly' then 12.0/26.0
                  when 'one_time' then 1 else 1 end;
    v_gross := round(coalesce(rec.rate,0) * v_factor, 2);
    v_total := v_total + v_gross; v_count := v_count + 1;
    v_seq := v_seq + 1; v_entry_id := null;

    if not p_dry_run then
      insert into disbursement_entry (batch_id, staff_id, facility_id, llc_id, staff_name, pay_basis, rate, days_worked, gross_disbursement, adjustments_total, net_disbursement)
      values (v_batch_id, rec.staff_id, rec.facility_id, v_llc, rec.name, 'monthly', rec.rate, null, v_gross, 0, v_gross)
      returning id into v_entry_id;
    end if;
    v_entries := v_entries || jsonb_build_object('seq',v_seq,'entry_id',v_entry_id,
      'staff_id',rec.staff_id,'staff',rec.name,'facility',v_facname,'llc',v_llc,
      'basis','monthly','rate',rec.rate,'factor',v_factor,'gross',v_gross,
      'adjustments',0,'adjustment_lines','[]'::jsonb,'net',v_gross);
  end loop;

  -- ── PASS 3: apply outstanding adjustments (NEW) ───────────────────────────
  -- One anchor entry per (staff_id, llc_id): highest gross, ties by emit order.
  -- Entries with a null llc are skipped — nothing can be matched against them.
  for arec in
    select distinct on (r.staff_id, r.llc)
           r.seq, r.staff_id, r.llc, r.entry_id, r.gross
      from jsonb_to_recordset(v_entries)
        as r(seq int, entry_id uuid, staff_id uuid, llc text, gross numeric)
     where r.llc is not null and r.staff_id is not null
     order by r.staff_id, r.llc, r.gross desc, r.seq
  loop
    select coalesce(sum(a.amount), 0),
           coalesce(array_agg(a.id order by a.created_at, a.id), '{}'::uuid[]),
           coalesce(jsonb_agg(jsonb_build_object(
             'id', a.id, 'type', a.adjustment_type, 'amount', a.amount,
             'description', a.description, 'period_start', a.period_start,
             'period_end', a.period_end, 'taxable_1099', a.taxable_1099
           ) order by a.created_at, a.id), '[]'::jsonb)
      into v_adj_sum, v_adj_ids, v_adj_lines
      from staff_payroll_adjustment a
     where a.applied = false
       and a.staff_id = arec.staff_id
       and a.llc_id   = arec.llc
       and a.period_start <= p_period_end;   -- roll-forward; see header

    -- Guard on the ID LIST, never on the sum: a +50 and a -50 in the same period
    -- net to zero but must still be consumed, or they reappear forever.
    if coalesce(array_length(v_adj_ids, 1), 0) = 0 then continue; end if;

    v_adj_total := v_adj_total + v_adj_sum;

    -- Fold into the payload so a dry run reports exactly what a real run writes.
    -- v_entries is 0-indexed; seq is 1-based.
    v_entries := jsonb_set(v_entries, array[(arec.seq - 1)::text, 'adjustments'], to_jsonb(round(v_adj_sum, 2)));
    v_entries := jsonb_set(v_entries, array[(arec.seq - 1)::text, 'adjustment_lines'], v_adj_lines);
    v_entries := jsonb_set(v_entries, array[(arec.seq - 1)::text, 'net'], to_jsonb(round(arec.gross + v_adj_sum, 2)));

    if not p_dry_run then
      -- GROSS IS NOT TOUCHED HERE. Only the net and the adjustment total.
      update disbursement_entry
         set adjustments_total = round(v_adj_sum, 2),
             net_disbursement  = round(gross_disbursement + v_adj_sum, 2)
       where id = arec.entry_id;

      -- Consumed. Never taken again by any later batch.
      update staff_payroll_adjustment
         set applied = true, applied_at = now(), applied_batch_id = v_batch_id
       where id = any(v_adj_ids) and applied = false;

      v_applied := v_applied + coalesce(array_length(v_adj_ids, 1), 0);
    end if;
  end loop;

  if not p_dry_run then
    update disbursement_batch
       set total_gross       = v_total,
           total_adjustments = round(v_adj_total, 2),
           total_net         = round(v_total + v_adj_total, 2),
           entry_count       = v_count
     where id = v_batch_id;
  end if;

  return jsonb_build_object('ok',true,'dry_run',p_dry_run,'batch_id',v_batch_id,
    'period_start',p_period_start,'period_end',p_period_end,'llc_id',p_llc_id,
    'entry_count',v_count,
    'total_gross',round(v_total,2),
    'total_adjustments',round(v_adj_total,2),
    'total_net',round(v_total + v_adj_total,2),
    'adjustments_applied',v_applied,
    -- Deductions can exceed gross. Surfaced, never clamped — see header.
    'negative_net_entries',(
      select coalesce(jsonb_agg(jsonb_build_object('staff',x.staff,'llc',x.llc,'gross',x.gross,'net',x.net)), '[]'::jsonb)
        from jsonb_to_recordset(v_entries) as x(staff text, llc text, gross numeric, net numeric)
       where x.net < 0),
    'entries',v_entries);
end; $fix$;


-- ── 8. Re-point the preview at the SAME matching rule ───────────────────────
-- get_period_payout_preview already read staff_payroll_adjustment, but with three
-- bugs that made it disagree with the batch:
--   (a) exact-period equality (period_start = s AND period_end = e) — so a rolled-
--       forward adjustment vanished from the preview entirely;
--   (b) NO llc_id filter — an adjustment showed against whichever LLC happened to
--       sort first, including an LLC the worker never works;
--   (c) the rn = 1 gate, a proxy for (b) that mis-fires on multi-LLC workers.
-- Now matched on (staff_id, llc_id) with period_start <= e, identical to PASS 3.
-- `agg` groups by (sid, pl) so there is exactly one preview row per worker/LLC —
-- the join cannot fan out, and the rn = 1 gate is no longer needed for
-- adjustments. It is KEPT for the loan deduction, which has no LLC dimension.
--
-- KNOWN DIVERGENCE (pre-existing, NOT changed here): the preview attributes to
-- coalesce(staff.payout_llc_override, facility.llc_id) while the batch attributes
-- to facility.llc_id. 4 of 159 staff carry an override. For those, an adjustment
-- pinned to the override LLC will preview but will not be taken by the batch.
-- Changing pay attribution is a policy call, not a bug fix — flagged separately.
CREATE OR REPLACE FUNCTION public.get_period_payout_preview(p_start date DEFAULT NULL::date, p_end date DEFAULT NULL::date)
 RETURNS TABLE(out_staff_id uuid, worker text, aka text, paying_llc text, worked_at text, days bigint, rate numeric, gross numeric, loan_deduction numeric, adjustments numeric, net_payout numeric, payment_method text, rate_missing boolean, day_source text)
 LANGUAGE plpgsql
 STABLE
AS $fix$
declare s date; e date;
begin
  if p_start is null then select period_start, period_end into s,e from get_pay_period(); else s:=p_start; e:=p_end; end if;
  return query
  with tc as (
    select t.staff_id as sid, t.facility_id as fid, t.work_date as wd from timecard t
    where t.work_date between s and e
      and coalesce(t.is_time_off,false)=false
      and t.status = 'approved'
      and coalesce(t.pay_code,'regular') = 'regular'
  ),
  sched as (
    select sa.staff_id as sid, sa.facility_id as fid, sa.service_date as wd
    from schedule_assignment sa
    where sa.service_date between s and e
    and not exists (
      select 1 from timecard t2
       where t2.staff_id = sa.staff_id
         and t2.work_date = sa.service_date
    )
  ),
  alldays as (
    select sid, fid, wd, 'timecard'::text src from tc
    union all select sid, fid, wd, 'schedule'::text src from sched
  ),
  base as (
    select st.id as sid, st.first_name||' '||st.last_name as w, array_to_string(st.aka_names,', ') ak,
           coalesce(st.payout_llc_override, f.llc_id) as pl,
           'H'||f.home_number||' ('||f.llc_id||')' as loc, a.wd,
           coalesce(sra.pay_rate, st.pay_rate) as r,
           coalesce(st.payment_method,'(unset)') pm, a.src
    from alldays a
    join staff st on st.id=a.sid
    join facility f on f.id=a.fid
    left join staff_role_assignment sra on sra.staff_id=st.id and sra.facility_id=f.id
  ),
  agg as (
    select sid, w, ak, pl, pm, string_agg(distinct loc, ', ') loc,
           count(distinct wd) d, max(r) r,
           case when bool_or(src='timecard') and bool_or(src='schedule') then 'mixed'
                when bool_or(src='timecard') then 'timecard' else 'schedule' end as src
    from base group by sid, w, ak, pl, pm
  ),
  ranked as (select a.*, row_number() over (partition by a.sid order by a.d desc, a.pl) rn from agg a),
  ln as (select l.staff_id lsid, sum(l.installment_amount) amt from staff_loan l where l.status='active' group by l.staff_id),
  -- Matched to PASS 3 of generate_disbursement_batch: unapplied, same LLC,
  -- period_start <= e (so closed-period adjustments still show).
  adj as (select a2.staff_id asid, a2.llc_id allc, sum(a2.amount) amt
            from staff_payroll_adjustment a2
           where not a2.applied and a2.period_start <= e
           group by a2.staff_id, a2.llc_id)
  select r.sid, r.w, nullif(r.ak,''), r.pl, r.loc, r.d, r.r, (r.d*r.r)::numeric,
         case when r.rn=1 then coalesce(ln.amt,0) else 0 end,
         coalesce(adj.amt,0),
         (r.d*r.r) - (case when r.rn=1 then coalesce(ln.amt,0) else 0 end)
                   + coalesce(adj.amt,0),
         r.pm, (r.r is null), r.src
  from ranked r
  left join ln  on ln.lsid = r.sid
  left join adj on adj.asid = r.sid and adj.allc = r.pl
  order by r.w, r.pl;
end $fix$;


-- ============================================================================
-- POST-APPLY VERIFICATION — run these after applying. All should pass.
-- ============================================================================
--
-- V1. Gross is untouched across the whole ledger. MUST return 0 rows.
--     (Every historical entry must still have net == gross, because no
--      adjustment has ever been applied to a historical batch.)
--
--   SELECT id, staff_name, gross_disbursement, net_disbursement
--     FROM public.disbursement_entry
--    WHERE net_disbursement <> gross_disbursement
--      AND adjustments_total = 0;
--
-- V2. Batch totals reconcile. MUST return 0 rows.
--
--   SELECT b.id, b.total_gross, b.total_net, b.total_adjustments
--     FROM public.disbursement_batch b
--    WHERE b.total_net <> b.total_gross + b.total_adjustments;
--
-- V3. taxable_1099 is consistent everywhere. MUST return 0 rows.
--
--   SELECT id, adjustment_type, taxable_1099
--     FROM public.staff_payroll_adjustment
--    WHERE taxable_1099 <> (adjustment_type = 'addition');
--
-- V4. taxable_1099 cannot be written wrong. BOTH must raise an error
--     (the trigger corrects, the CHECK rejects a trigger-less write).
--
--   -- must come back with taxable_1099 = false, NOT true:
--   -- INSERT INTO public.staff_payroll_adjustment
--   --   (staff_id, period_start, period_end, adjustment_type, amount, description, llc_id, taxable_1099)
--   -- VALUES ('<some staff uuid>', current_date, current_date, 'deduction', -1, 'trigger probe', 'LLC-0001', true)
--   -- RETURNING taxable_1099;
--   -- (then DELETE it)
--
--   -- must FAIL with staff_payroll_adjustment_taxable_1099_derived:
--   -- SET session_replication_role = replica;
--   -- INSERT INTO public.staff_payroll_adjustment
--   --   (staff_id, period_start, period_end, adjustment_type, amount, description, llc_id, taxable_1099)
--   -- VALUES ('<some staff uuid>', current_date, current_date, 'deduction', -1, 'check probe', 'LLC-0001', true);
--   -- RESET session_replication_role;
--
-- V5. Nothing is stranded: every unapplied adjustment has an LLC.
--
--   SELECT count(*) AS unapplied_without_llc
--     FROM public.staff_payroll_adjustment
--    WHERE applied = false AND llc_id IS NULL;   -- expect 0
--
-- V6. What the next real run will take (dry run — writes nothing):
--
--   SELECT jsonb_pretty(public.generate_disbursement_batch(
--            p.period_start, p.period_end, 'LLC-0001', false, true))
--     FROM get_pay_period() p;
--
-- V7. Outstanding ledger — the five rows that were being applied by hand:
--
--   SELECT a.id, s.first_name||' '||s.last_name AS worker, a.llc_id,
--          a.adjustment_type, a.amount, a.period_start, a.period_end, a.taxable_1099
--     FROM public.staff_payroll_adjustment a
--     JOIN public.staff s ON s.id = a.staff_id
--    WHERE a.applied = false
--    ORDER BY a.llc_id, a.created_at;
--
-- ============================================================================
-- ROLLBACK
-- ============================================================================
--
-- R1. Hand back the adjustments consumed by one batch (use this when a draft
--     batch is discarded — deleting the batch cascades its entries but the
--     adjustments would otherwise stay spent):
--
--   UPDATE public.staff_payroll_adjustment
--      SET applied = false, applied_at = NULL, applied_batch_id = NULL
--    WHERE applied_batch_id = '<batch uuid>';
--
-- R2. Restore both functions to their pre-migration behaviour. The snapshots in
--     supabase/functions-snapshot/generate_disbursement_batch.sql and
--     .../get_period_payout_preview.sql are DELIBERATELY left at the pre-migration
--     definitions (that directory is a photo of what is live, and this migration
--     is not applied yet). Re-run those two files verbatim in the SQL editor to
--     revert: the calc goes back to ignoring adjustments, the preview goes back to
--     exact-period matching. Re-snapshot the directory only after this migration
--     has actually been applied.
--
-- R3. Full structural revert (only if the columns themselves must go — this
--     DESTROYS the net figures, so export disbursement_entry first):
--
--   ALTER TABLE public.staff_payroll_adjustment DROP CONSTRAINT IF EXISTS staff_payroll_adjustment_taxable_1099_derived;
--   DROP TRIGGER IF EXISTS trg_spa_derive_taxable_1099 ON public.staff_payroll_adjustment;
--   DROP FUNCTION IF EXISTS public.spa_derive_taxable_1099();
--   ALTER TABLE public.staff_payroll_adjustment ALTER COLUMN taxable_1099 SET DEFAULT true;
--   ALTER TABLE public.staff_payroll_adjustment ALTER COLUMN llc_id DROP NOT NULL;
--   DROP INDEX IF EXISTS public.idx_spa_unapplied_lookup;
--   ALTER TABLE public.staff_payroll_adjustment DROP CONSTRAINT IF EXISTS staff_payroll_adjustment_applied_batch_id_fkey;
--   ALTER TABLE public.staff_payroll_adjustment DROP COLUMN IF EXISTS applied_batch_id;
--   ALTER TABLE public.staff_payroll_adjustment DROP COLUMN IF EXISTS applied_at;
--   ALTER TABLE public.disbursement_entry DROP COLUMN IF EXISTS adjustments_total;
--   ALTER TABLE public.disbursement_entry DROP COLUMN IF EXISTS net_disbursement;
--   ALTER TABLE public.disbursement_batch DROP COLUMN IF EXISTS total_adjustments;
--   ALTER TABLE public.disbursement_batch DROP COLUMN IF EXISTS total_net;
-- ============================================================================
