-- ============================================================================
-- Payroll adjustments reach the payout
--
-- public.staff_payroll_adjustment has existed and been filled in by hand, but
-- generate_disbursement_batch never read it. Every adjustment to date was
-- applied outside the system. This migration makes the calc read the table.
--
-- THE ONE RULE THAT MUST NOT BE GOT WRONG — GROSS AND NET ARE DIFFERENT NUMBERS
--
--   gross_disbursement  = rate x days. UNCHANGED by this migration. It is what
--                         the contractor EARNED and it is what goes on their
--                         1099. A deduction NEVER reduces it.
--   net_disbursement    = gross + sum(adjustments). NEW. It is what the check
--                         is written for.
--
-- A deduction recovers money SSC advanced on the contractor's behalf (a Lyft
-- ride, a TB test). The contractor still earned full gross; SSC is recovering a
-- debt out of the payment. If a deduction reduced gross, every affected 1099
-- would be understated. Downstream consumers must therefore pick deliberately:
--
--   1099 / earnings reporting ....... gross_disbursement   (StaffDetail.jsx
--                                     payout history + per-year totals)
--   what to actually pay ............ net_disbursement     (check writing,
--                                     disbursement export, payout preview)
--
-- Additive and idempotent throughout: every ADD COLUMN is IF NOT EXISTS, every
-- constraint and trigger is dropped-if-exists before create, and the backfills
-- are guarded so a second run cannot change a row twice.
--
-- Post-apply verification queries and a rollback snippet are at the bottom.
-- ============================================================================

BEGIN;

-- ---------------------------------------------------------------------------
-- 1. NET COLUMNS
--
-- Added alongside gross, never replacing it. Existing rows are backfilled to
-- net = gross, which is exactly right: no historical batch had adjustments.
-- ---------------------------------------------------------------------------

ALTER TABLE public.disbursement_entry
  ADD COLUMN IF NOT EXISTS adjustments_total numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS net_disbursement  numeric NOT NULL DEFAULT 0;

ALTER TABLE public.disbursement_batch
  ADD COLUMN IF NOT EXISTS total_adjustments numeric NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS total_net         numeric NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.disbursement_entry.gross_disbursement IS
  'What the contractor EARNED (rate x days). Goes on the 1099. Never reduced by a deduction.';
COMMENT ON COLUMN public.disbursement_entry.adjustments_total IS
  'Sum of staff_payroll_adjustment.amount consumed by this entry. Deductions are negative.';
COMMENT ON COLUMN public.disbursement_entry.net_disbursement IS
  'gross_disbursement + adjustments_total. What the check is written for. NOT a 1099 figure.';
COMMENT ON COLUMN public.disbursement_batch.total_net IS
  'Sum of entry net_disbursement. What this batch actually pays out.';

-- Backfill legacy rows. The guard is three-part on purpose: a genuinely
-- fully-deducted future row (gross 500, adjustments -500, net 0) has
-- adjustments_total <> 0, so re-running this can never overwrite it.
UPDATE public.disbursement_entry
   SET net_disbursement = gross_disbursement
 WHERE adjustments_total = 0
   AND net_disbursement = 0
   AND gross_disbursement <> 0;

UPDATE public.disbursement_batch
   SET total_net = total_gross
 WHERE total_adjustments = 0
   AND total_net = 0
   AND total_gross <> 0;

-- ---------------------------------------------------------------------------
-- 2. ADJUSTMENT PROVENANCE
--
-- Which batch consumed an adjustment, and when. Without this, `applied = true`
-- is a dead end: if a draft batch is discarded the adjustment is stranded as
-- spent and the money is quietly lost. See the release trigger in section 5.
--
-- reason_code carries the dropdown selection from the UI. description stays the
-- human sentence (it is NOT NULL and every existing row has one).
-- ---------------------------------------------------------------------------

ALTER TABLE public.staff_payroll_adjustment
  ADD COLUMN IF NOT EXISTS applied_batch_id uuid,
  ADD COLUMN IF NOT EXISTS applied_at       timestamptz,
  ADD COLUMN IF NOT EXISTS reason_code      text;

DO $fix$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conrelid = 'public.staff_payroll_adjustment'::regclass
       AND conname  = 'staff_payroll_adjustment_applied_batch_id_fkey'
  ) THEN
    ALTER TABLE public.staff_payroll_adjustment
      ADD CONSTRAINT staff_payroll_adjustment_applied_batch_id_fkey
      FOREIGN KEY (applied_batch_id)
      REFERENCES public.disbursement_batch(id) ON DELETE SET NULL;
  END IF;
END $fix$;

CREATE INDEX IF NOT EXISTS idx_spa_open_by_llc
  ON public.staff_payroll_adjustment (llc_id, staff_id, period_start)
  WHERE applied = false;

-- ---------------------------------------------------------------------------
-- 3. taxable_1099 IS DERIVED, NEVER ENTERED
--
--   addition      -> true   (1099 income: a bonus is earnings)
--   deduction     -> false  (recovering money already advanced)
--   reimbursement -> false  (paying back an expense, not income)
--
-- WHY A TRIGGER AND NOT A GENERATED COLUMN. A STORED generated column is the
-- stronger guarantee, but taxable_1099 already exists, and Postgres cannot
-- convert an existing column into a generated one — it would have to be dropped
-- and re-added. That is a destructive rewrite (this migration must be additive)
-- and it would hard-error every INSERT that names taxable_1099, including
-- Troy's own SQL. A BEFORE trigger instead OVERWRITES whatever any path
-- supplies — UI, RPC, direct SQL, COPY — and breaks nothing.
--
-- The CHECK constraint below then makes the invariant declarative and
-- self-documenting. It can never fire in practice because the trigger has
-- already corrected the row; it is there so the guarantee survives even if
-- someone disables the trigger.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.spa_derive_taxable_1099()
RETURNS trigger
LANGUAGE plpgsql
AS $fix$
BEGIN
  NEW.taxable_1099 := (NEW.adjustment_type = 'addition');
  RETURN NEW;
END;
$fix$;

DROP TRIGGER IF EXISTS trg_spa_derive_taxable_1099 ON public.staff_payroll_adjustment;
CREATE TRIGGER trg_spa_derive_taxable_1099
  BEFORE INSERT OR UPDATE ON public.staff_payroll_adjustment
  FOR EACH ROW EXECUTE FUNCTION public.spa_derive_taxable_1099();

-- Normalise anything already on file (all 9 current rows already conform).
UPDATE public.staff_payroll_adjustment
   SET taxable_1099 = (adjustment_type = 'addition')
 WHERE taxable_1099 IS DISTINCT FROM (adjustment_type = 'addition');

ALTER TABLE public.staff_payroll_adjustment
  DROP CONSTRAINT IF EXISTS staff_payroll_adjustment_taxable_1099_derived;
ALTER TABLE public.staff_payroll_adjustment
  ADD CONSTRAINT staff_payroll_adjustment_taxable_1099_derived
  CHECK (taxable_1099 = (adjustment_type = 'addition'));

-- ---------------------------------------------------------------------------
-- 4. llc_id IS REQUIRED
--
-- An adjustment with no LLC can never be matched to a batch, so it silently
-- never gets taken. Set NOT NULL — but only once the existing NULL rows are
-- backfilled. Per instruction this REPORTS rather than fails, so applying this
-- migration before the backfill is safe and can simply be re-run afterwards.
-- ---------------------------------------------------------------------------

DO $fix$
DECLARE
  v_nulls int;
  v_already boolean;
BEGIN
  SELECT count(*) INTO v_nulls
    FROM public.staff_payroll_adjustment WHERE llc_id IS NULL;

  SELECT attnotnull INTO v_already
    FROM pg_attribute
   WHERE attrelid = 'public.staff_payroll_adjustment'::regclass
     AND attname  = 'llc_id';

  IF v_already THEN
    RAISE NOTICE '[payroll-adjustments] llc_id is already NOT NULL — nothing to do.';
  ELSIF v_nulls > 0 THEN
    RAISE WARNING '[payroll-adjustments] SKIPPED the llc_id NOT NULL constraint: % row(s) still have llc_id IS NULL. Those rows can never be matched to a batch. Backfill them and then run: ALTER TABLE public.staff_payroll_adjustment ALTER COLUMN llc_id SET NOT NULL;', v_nulls;
  ELSE
    ALTER TABLE public.staff_payroll_adjustment ALTER COLUMN llc_id SET NOT NULL;
    RAISE NOTICE '[payroll-adjustments] llc_id set NOT NULL.';
  END IF;
END $fix$;

-- ---------------------------------------------------------------------------
-- 5. RELEASE AN ADJUSTMENT IF ITS BATCH IS DELETED
--
-- disbursement_entry cascades on batch delete. Without this, the adjustments
-- that batch consumed would stay applied = true forever and the deduction would
-- never be recovered / the bonus never paid.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.spa_release_on_batch_delete()
RETURNS trigger
LANGUAGE plpgsql
AS $fix$
BEGIN
  UPDATE public.staff_payroll_adjustment
     SET applied = false, applied_batch_id = NULL, applied_at = NULL
   WHERE applied_batch_id = OLD.id;
  RETURN OLD;
END;
$fix$;

DROP TRIGGER IF EXISTS trg_spa_release_on_batch_delete ON public.disbursement_batch;
CREATE TRIGGER trg_spa_release_on_batch_delete
  BEFORE DELETE ON public.disbursement_batch
  FOR EACH ROW EXECUTE FUNCTION public.spa_release_on_batch_delete();

-- ---------------------------------------------------------------------------
-- 6. THE MATCHER — the single definition of "which adjustments apply"
--
-- generate_disbursement_batch (both its real and its dry-run path) and
-- get_period_payout_preview all call this. One definition means the preview and
-- the actual payout can never drift apart, which is the whole reason the
-- adjustments were being applied by hand in the first place.
--
-- ROLL FORWARD: the period test is `period_start <= p_period_end`, NOT an exact
-- period match. An adjustment from a period that has already closed keeps
-- getting offered to the next batch for that LLC until it is actually taken.
-- Nobody has to re-date it. (Three live rows are from the closed 7/11-7/24
-- period and need exactly this.)
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.payroll_adjustments_for_batch(
  p_staff_id   uuid,
  p_llc_id     text,
  p_period_end date
)
RETURNS TABLE (id uuid, amount numeric, adjustment_type text, description text)
LANGUAGE sql
STABLE
AS $fix$
  SELECT a.id, a.amount, a.adjustment_type, a.description
    FROM public.staff_payroll_adjustment a
   WHERE a.applied = false           -- never taken twice
     AND a.staff_id = p_staff_id
     AND a.llc_id IS NOT NULL        -- an unpinned adjustment matches nothing
     AND a.llc_id = p_llc_id         -- only the LLC that is actually paying
     AND a.period_start <= p_period_end;  -- roll forward until taken
$fix$;

-- ---------------------------------------------------------------------------
-- 7. generate_disbursement_batch
--
-- PASS 1 (daily) and PASS 2 (monthly) are UNCHANGED in how they compute gross.
-- Pay-rate resolution stays COALESCE(sra.pay_rate, s.pay_rate) exactly as it
-- was, including the SELECT..INTO that takes one staff_role_assignment row.
-- The only edits to those passes are: staff_id is now included in the returned
-- entries payload, and the INSERT seeds net_disbursement = gross.
--
-- PASS 3 is new and applies the adjustments.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.generate_disbursement_batch(
  p_period_start date,
  p_period_end   date,
  p_llc_id       text    DEFAULT NULL::text,
  p_mark_paid    boolean DEFAULT false,
  p_dry_run      boolean DEFAULT true
)
RETURNS jsonb
LANGUAGE plpgsql
AS $fix$
declare
  v_batch_id uuid; rec record;
  v_rate numeric; v_type text; v_llc text; v_facname text; v_name text;
  v_gross numeric; v_factor numeric;
  v_total numeric := 0; v_count int := 0; v_entries jsonb := '[]'::jsonb;
  -- PASS 3 state
  v_pair_adj numeric; v_pair_ids uuid[]; v_pair_n int;
  v_adj_total numeric := 0; v_adj_rows jsonb := '[]'::jsonb;
  v_applied_ids uuid[] := '{}'::uuid[];
begin
  if p_period_start is null or p_period_end is null or p_period_start > p_period_end then
    return jsonb_build_object('ok',false,'error','invalid period');
  end if;

  if not p_dry_run then
    insert into disbursement_batch (period_start, period_end, llc_id, status)
    values (p_period_start, p_period_end, p_llc_id, 'draft') returning id into v_batch_id;
  end if;

  -- ── PASS 1 — daily workers, from approved timecards ──────────────────────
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

    -- GROSS. rate x days. Adjustments never touch this line.
    v_gross := round(coalesce(v_rate,0) * rec.days, 2);
    v_total := v_total + v_gross; v_count := v_count + 1;

    if not p_dry_run then
      insert into disbursement_entry (batch_id, staff_id, facility_id, llc_id, staff_name,
                                      pay_basis, rate, days_worked, gross_disbursement,
                                      adjustments_total, net_disbursement)
      values (v_batch_id, rec.staff_id, rec.facility_id, v_llc, v_name,
              'daily', v_rate, rec.days, v_gross, 0, v_gross);
      if p_mark_paid then
        update timecard set status='paid', disbursement_batch_id=v_batch_id
        where staff_id=rec.staff_id and facility_id=rec.facility_id and status='approved'
          and is_time_off=false and coalesce(pay_code,'regular')='regular'
          and work_date between p_period_start and p_period_end;
      end if;
    end if;
    v_entries := v_entries || jsonb_build_object('staff',v_name,'staff_id',rec.staff_id,
      'facility',v_facname,'llc',v_llc,
      'basis','daily','rate',v_rate,'days',rec.days,'gross',v_gross);
  end loop;

  -- ── PASS 2 — monthly/salaried workers ────────────────────────────────────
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

    if not p_dry_run then
      insert into disbursement_entry (batch_id, staff_id, facility_id, llc_id, staff_name,
                                      pay_basis, rate, days_worked, gross_disbursement,
                                      adjustments_total, net_disbursement)
      values (v_batch_id, rec.staff_id, rec.facility_id, v_llc, rec.name,
              'monthly', rec.rate, null, v_gross, 0, v_gross);
    end if;
    v_entries := v_entries || jsonb_build_object('staff',rec.name,'staff_id',rec.staff_id,
      'facility',v_facname,'llc',v_llc,
      'basis','monthly','rate',rec.rate,'factor',v_factor,'gross',v_gross);
  end loop;

  -- ── PASS 3 — adjustments ─────────────────────────────────────────────────
  -- Matched per (staff, LLC) and taken ONCE. A caregiver can hold two entries
  -- under one LLC (two homes in the same entity); the adjustment lands on the
  -- larger-gross entry, never on both.
  if not p_dry_run then
    for rec in
      select e.id as entry_id, e.staff_id, e.llc_id, e.staff_name
        from (
          select de.id, de.staff_id, de.llc_id, de.staff_name,
                 row_number() over (partition by de.staff_id, de.llc_id
                                    order by de.gross_disbursement desc, de.id) as rn
            from disbursement_entry de
           where de.batch_id = v_batch_id
        ) e
       where e.rn = 1 and e.llc_id is not null
    loop
      select coalesce(sum(a.amount),0), coalesce(array_agg(a.id), '{}'::uuid[]), count(*)
        into v_pair_adj, v_pair_ids, v_pair_n
        from payroll_adjustments_for_batch(rec.staff_id, rec.llc_id, p_period_end) a;

      if v_pair_n > 0 then
        -- gross_disbursement is deliberately NOT in this SET list.
        update disbursement_entry
           set adjustments_total = v_pair_adj,
               net_disbursement  = round(gross_disbursement + v_pair_adj, 2)
         where id = rec.entry_id;

        v_adj_total   := v_adj_total + v_pair_adj;
        v_applied_ids := v_applied_ids || v_pair_ids;
        v_adj_rows    := v_adj_rows || jsonb_build_object(
          'staff', rec.staff_name, 'llc', rec.llc_id,
          'amount', v_pair_adj, 'count', v_pair_n);
      end if;
    end loop;

    -- Consumed. Stamped with the batch so it can be released if that batch is
    -- ever deleted (trg_spa_release_on_batch_delete).
    if array_length(v_applied_ids, 1) > 0 then
      update staff_payroll_adjustment
         set applied = true, applied_batch_id = v_batch_id, applied_at = now()
       where id = any(v_applied_ids);
    end if;

    update disbursement_batch
       set total_gross       = round(v_total, 2),
           total_adjustments = round(v_adj_total, 2),
           total_net         = round(v_total + v_adj_total, 2),
           entry_count       = v_count
     where id = v_batch_id;
  else
    -- DRY RUN — same matcher, zero writes. Nothing is marked applied.
    for rec in
      select x.staff_id, x.llc, max(x.staff) as staff_name
        from jsonb_to_recordset(v_entries)
          as x(staff_id uuid, llc text, staff text, gross numeric)
       where x.staff_id is not null and x.llc is not null
       group by x.staff_id, x.llc
    loop
      select coalesce(sum(a.amount),0), count(*)
        into v_pair_adj, v_pair_n
        from payroll_adjustments_for_batch(rec.staff_id, rec.llc, p_period_end) a;

      if v_pair_n > 0 then
        v_adj_total := v_adj_total + v_pair_adj;
        v_adj_rows  := v_adj_rows || jsonb_build_object(
          'staff', rec.staff_name, 'llc', rec.llc,
          'amount', v_pair_adj, 'count', v_pair_n);
      end if;
    end loop;
  end if;

  return jsonb_build_object('ok',true,'dry_run',p_dry_run,'batch_id',v_batch_id,
    'period_start',p_period_start,'period_end',p_period_end,'llc_id',p_llc_id,
    'entry_count',v_count,
    'total_gross',round(v_total,2),
    'total_adjustments',round(v_adj_total,2),
    'total_net',round(v_total + v_adj_total,2),
    'adjustments',v_adj_rows,
    'adjustments_marked_applied', (not p_dry_run),
    'entries',v_entries);
end; $fix$;

-- ---------------------------------------------------------------------------
-- 8. get_period_payout_preview — same matcher, so preview == payout
--
-- The preview already showed an `adjustments` column, but it matched on an
-- EXACT period (period_start = s AND period_end = e) and ignored llc_id
-- entirely, attaching a caregiver's whole adjustment total to whichever LLC row
-- had the most days. That is two disagreements with the batch calc. Both are
-- replaced by the shared matcher.
--
-- The RETURNS TABLE signature is unchanged — the frontend
-- (PayoutPreviewPanel.jsx) keeps reading gross / loan_deduction / adjustments /
-- net_payout exactly as before.
--
-- KNOWN, DELIBERATELY UNCHANGED: this function groups by the PAYING llc
-- (coalesce(payout_llc_override, f.llc_id)) while generate_disbursement_batch
-- uses the facility's own f.llc_id. 4 of 159 staff currently have an override,
-- so for those the preview and the batch can attribute an adjustment to
-- different LLCs. Reconciling that changes WHICH ENTITY PAYS someone, which is
-- an owner decision and well outside this change.
-- ---------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.get_period_payout_preview(
  p_start date DEFAULT NULL::date,
  p_end   date DEFAULT NULL::date
)
RETURNS TABLE(out_staff_id uuid, worker text, aka text, paying_llc text, worked_at text,
              days bigint, rate numeric, gross numeric, loan_deduction numeric,
              adjustments numeric, net_payout numeric, payment_method text,
              rate_missing boolean, day_source text)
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
    -- One row per (staff, paying LLC), so the lateral below cannot double-count.
    select sid, w, ak, pl, pm, string_agg(distinct loc, ', ') loc,
           count(distinct wd) d, max(r) r,
           case when bool_or(src='timecard') and bool_or(src='schedule') then 'mixed'
                when bool_or(src='timecard') then 'timecard' else 'schedule' end as src
    from base group by sid, w, ak, pl, pm
  ),
  ranked as (select a.*, row_number() over (partition by a.sid order by a.d desc, a.pl) rn from agg a),
  ln as (select l.staff_id lsid, sum(l.installment_amount) amt from staff_loan l where l.status='active' group by l.staff_id)
  select r.sid, r.w, nullif(r.ak,''), r.pl, r.loc, r.d, r.r, (r.d*r.r)::numeric,
         case when r.rn=1 then coalesce(ln.amt,0) else 0 end,
         coalesce(pa.amt,0),
         (r.d*r.r) - (case when r.rn=1 then coalesce(ln.amt,0) else 0 end)
                   + coalesce(pa.amt,0),
         r.pm, (r.r is null), r.src
  from ranked r
  left join ln on ln.lsid=r.sid
  left join lateral (
    select coalesce(sum(x.amount),0) as amt
      from payroll_adjustments_for_batch(r.sid, r.pl, e) x
  ) pa on true
  order by r.w, r.pl;
end $fix$;

COMMIT;

-- ============================================================================
-- POST-APPLY VERIFICATION
--
-- Run these after applying. Nothing below writes.
--
-- V1. GROSS PARITY — the number that must not move. Compare against the
--     pre-migration baseline captured on 2026-08-01 for 7/25-8/7:
--       entry_count = 15, total_gross = 4500.00
--     total_net may differ; total_gross may NOT.
--
--   select (generate_disbursement_batch('2026-07-25','2026-08-07',null,false,true)) as r;
--   -- read r->>'entry_count', r->>'total_gross', r->>'total_net'
--
-- V2. WHICH ADJUSTMENTS THE NEXT BATCH WOULD TAKE (dry run, marks nothing):
--
--   select jsonb_pretty(
--     (generate_disbursement_batch('2026-07-25','2026-08-07',null,false,true))->'adjustments');
--
-- V3. DRY RUN MARKS NOTHING APPLIED — must return 0:
--
--   select count(*) from staff_payroll_adjustment
--    where applied_at is not null
--      and applied_at > now() - interval '1 minute';
--
-- V4. ROLL FORWARD — an unapplied adjustment from a CLOSED period is still
--     offered to the next batch for its LLC. Must return the 7/11-7/24 rows:
--
--   select a.id, a.period_start, a.period_end, a.llc_id, a.amount
--     from staff_payroll_adjustment a
--    where a.applied = false and a.period_start <= '2026-08-07'
--    order by a.period_start;
--
-- V5. LLC ISOLATION — an adjustment pinned to LLC-0009 must not appear for a
--     batch that pays the same person at LLC-0001. Must return 0 rows:
--
--   select * from payroll_adjustments_for_batch(
--     (select staff_id from staff_payroll_adjustment
--       where llc_id='LLC-0009' and applied=false limit 1),
--     'LLC-0001', '2026-08-07');
--
-- V6. taxable_1099 CANNOT BE SET WRONG BY ANY PATH, INCLUDING DIRECT SQL.
--     Both of these must come back with the DERIVED value, not the one written:
--
--   begin;
--     insert into staff_payroll_adjustment
--       (staff_id, period_start, period_end, adjustment_type, amount, description,
--        llc_id, taxable_1099)
--     values ((select id from staff limit 1), '2026-08-08','2026-08-21',
--             'deduction', -1.00, 'trigger probe', 'LLC-0001', true)
--     returning taxable_1099;                       -- expect: false
--     update staff_payroll_adjustment set taxable_1099 = true
--      where description = 'trigger probe' returning taxable_1099;  -- expect: false
--   rollback;
--
-- V7. NET = GROSS + ADJUSTMENTS on every entry ever written. Must return 0:
--
--   select count(*) from disbursement_entry
--    where round(net_disbursement,2)
--       <> round(gross_disbursement + adjustments_total, 2);
--
-- V8. NO ADJUSTMENT TAKEN TWICE. Must return 0:
--
--   select id, count(*) from staff_payroll_adjustment a
--    where a.applied and a.applied_batch_id is null and a.applied_at is not null
--    group by id having count(*) > 1;
--
-- ============================================================================
-- ROLLBACK
--
-- Restores the previous behaviour. The net columns are LEFT IN PLACE on purpose
-- — dropping them would destroy the record of what was actually paid on any
-- batch generated in the meantime. They simply stop being written.
--
--   BEGIN;
--   -- 1. release anything this change marked applied (only if you are undoing
--   --    a batch that has NOT been paid out):
--   -- update staff_payroll_adjustment
--   --    set applied=false, applied_batch_id=null, applied_at=null
--   --  where applied_batch_id = '<batch-uuid>';
--
--   DROP TRIGGER IF EXISTS trg_spa_derive_taxable_1099 ON public.staff_payroll_adjustment;
--   DROP TRIGGER IF EXISTS trg_spa_release_on_batch_delete ON public.disbursement_batch;
--   ALTER TABLE public.staff_payroll_adjustment
--     DROP CONSTRAINT IF EXISTS staff_payroll_adjustment_taxable_1099_derived;
--   ALTER TABLE public.staff_payroll_adjustment ALTER COLUMN llc_id DROP NOT NULL;
--   -- then restore the two functions from
--   --   supabase/functions-snapshot/generate_disbursement_batch.sql
--   --   supabase/functions-snapshot/get_period_payout_preview.sql
--   -- as they stood in the commit before this migration.
--   COMMIT;
-- ============================================================================
