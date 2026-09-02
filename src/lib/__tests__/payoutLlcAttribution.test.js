import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

// ── WHY THIS EXISTS ─────────────────────────────────────────────────────────
// get_period_payout_preview computed per-worker adjustment and loan totals
// keyed on staff_id ALONE, then attached the whole amount to the row where
// rn = 1 — the LLC that happened to give that worker the most days in the
// period. staff_payroll_adjustment.llc_id was populated on all 25 rows and
// simply ignored; staff_loan had no llc_id column at all.
//
// So an Abounding Peace bonus was paid out of Legacy Lane, and Legacy Senior
// Care's advance was repaid out of whichever company worked that caregiver
// most. Wrong per entity, and wrong on the 1099.
//
// ── WHAT THESE TESTS ARE, AND ARE NOT ───────────────────────────────────────
// The rule lives in Postgres and this repo's suite has no Postgres, so these
// are STRUCTURAL assertions over the migration: they pin the specific clauses
// that encode each part of the rule, and each one names the defect it prevents.
// They cannot execute the SQL.
//
// The BEHAVIOUR was verified separately by running the rewritten query
// read-only against production for the 2026-08-22 → 2026-09-04 period. Two of
// the four unapplied adjustment groups moved to the company that actually owned
// them and none fell back or vanished:
//
//   Deaja Colline Malcolm  -$54.96  tagged Abounding Peace, was charged to
//                                   Legacy Lane Senior Living
//   Torika Cowa            -$22.92  tagged Loving Legacy Senior Care, was
//                                   charged to Diana Garcia (Sole Proprietor)

const MIGRATIONS = path.join(process.cwd(), 'supabase/migrations');
const read = (f) => fs.readFileSync(path.join(MIGRATIONS, f), 'utf8');

const PREVIEW = read('20260902130200_payout_preview_llc_aware.sql');
const LOAN_COL = read('20260902130100_staff_loan_llc_id.sql');

// SQL line comments carry the WHY for each of these migrations, including
// quotations of the OLD buggy code and references to tables this change
// deliberately leaves alone. A "must not appear" assertion has to be about the
// CODE, so strip the prose first.
const code = (sql) => sql.replace(/^\s*--.*$/gm, '');

describe('the preview aggregates adjustments per COMPANY, not per worker', () => {
  it('groups adjustments on (staff_id, llc_id)', () => {
    // The defect was `group by a2.staff_id` alone.
    expect(PREVIEW).toContain('group by a2.staff_id, a2.llc_id');
    expect(code(PREVIEW)).not.toMatch(/group by a2\.staff_id\s*$/m);
  });

  it('carries llc_id through the adjustment aggregate so it can be matched', () => {
    expect(PREVIEW).toContain('select a2.staff_id asid, a2.llc_id allc, sum(a2.amount) amt');
  });

  it('joins the money to the row for ITS OWN llc before considering a fallback', () => {
    expect(PREVIEW).toContain('left join ranked      m on m.sid = x.asid and m.pl = x.allc');
  });

  it('joins the final result on the llc as well as the worker', () => {
    // Joining on the worker alone would put one company's total on every one of
    // that worker's rows.
    expect(PREVIEW).toContain('left join adj on adj.asid = r.sid and adj.pl = r.pl');
    expect(PREVIEW).toContain('left join ln  on ln.lsid  = r.sid and ln.pl  = r.pl');
  });

  it('no longer gates the amount on rn = 1', () => {
    // The old body read:
    //   case when r.rn=1 then coalesce(adj.amt,0) else 0 end
    expect(code(PREVIEW)).not.toMatch(/case\s+when\s+r\.rn\s*=\s*1\s+then\s+coalesce\(adj\.amt/);
    expect(code(PREVIEW)).not.toMatch(/case\s+when\s+r\.rn\s*=\s*1\s+then\s+coalesce\(ln\.amt/);
  });
});

describe('loan installments follow the lending company', () => {
  it('adds a nullable llc_id to staff_loan and guesses nothing', () => {
    expect(LOAN_COL).toContain('ADD COLUMN IF NOT EXISTS llc_id text');
    // No UPDATE anywhere: reading a company name out of a free-text note and
    // writing it into a financial attribution column is how a repayment lands
    // on the wrong 1099.
    expect(code(LOAN_COL)).not.toMatch(/\bUPDATE\s+public\.staff_loan\b/i);
    expect(code(LOAN_COL)).not.toMatch(/\bset\s+llc_id\s*=/i);
  });

  it('reads the loan llc through to the attachment', () => {
    expect(PREVIEW).toContain('select l.id lid, l.staff_id lsid, l.llc_id lllc, l.installment_amount amt');
    expect(PREVIEW).toContain('left join ranked      m on m.sid = x.lsid and m.pl = x.lllc');
  });

  it('still only offers an installment this period has not already taken', () => {
    // Pre-existing behaviour from 2026-08-12 and load-bearing: without it a
    // top-up run takes the same installment twice and shows a negative net.
    expect(PREVIEW).toContain('not exists (select 1 from staff_loan_installment i');
    expect(PREVIEW).toContain('where i.loan_id = l.id and i.period_start = s and i.period_end = e');
  });
});

describe('money with no company keeps its old behaviour and is flagged', () => {
  it('falls back to the rn = 1 row so nothing silently disappears', () => {
    expect(PREVIEW).toContain('primary_row as (select r.sid, r.pl from ranked r where r.rn = 1)');
    // coalesce(matched row, rn = 1 row) — the fallback, for loans and
    // adjustments alike.
    expect(PREVIEW).toContain('coalesce(m.pl, p.pl) as pl');
  });

  it('sets llc_unassigned when the money had no llc, or none that matched a row', () => {
    expect(PREVIEW).toContain('(x.lllc is null or m.pl is null) as unassigned');
    expect(PREVIEW).toContain('(x.allc is null or m.pl is null) as unassigned');
  });

  it('surfaces the flag on the row, true if EITHER the loan or the adjustment fell back', () => {
    expect(PREVIEW).toContain('(coalesce(ln.unassigned, false) or coalesce(adj.unassigned, false))');
  });

  it('drops money only when the worker has no row at all in the period', () => {
    // `where a.pl is not null` — there is genuinely nothing to attach to, which
    // is what the old function did too.
    expect(PREVIEW).toContain('from ln_att a where a.pl is not null');
    expect(PREVIEW).toContain('from adj_att a where a.pl is not null');
  });
});

describe('the function contract the payroll screen depends on', () => {
  it('DROPS the old signature before creating, rather than CREATE OR REPLACE', () => {
    // CREATE OR REPLACE cannot change a return type, and a changed argument
    // list would make an OVERLOAD rather than a replacement — leaving the old
    // buggy function still callable.
    const dropAt = PREVIEW.indexOf('DROP FUNCTION IF EXISTS public.get_period_payout_preview(date, date)');
    const createAt = PREVIEW.indexOf('CREATE FUNCTION public.get_period_payout_preview');
    expect(dropAt).toBeGreaterThanOrEqual(0);
    expect(createAt).toBeGreaterThan(dropAt);
    expect(code(PREVIEW)).not.toContain('CREATE OR REPLACE FUNCTION public.get_period_payout_preview');
  });

  it('re-grants execute, because DROP takes the ACL with it', () => {
    expect(PREVIEW).toContain(
      'GRANT EXECUTE ON FUNCTION public.get_period_payout_preview(date, date) TO anon, authenticated, service_role;',
    );
  });

  it('keeps every existing output column, in order, and adds the new one last', () => {
    const existing = [
      'out_staff_id', 'worker', 'aka', 'paying_llc', 'worked_at', 'days', 'rate',
      'gross', 'loan_deduction', 'adjustments', 'net_payout', 'payment_method',
      'rate_missing', 'day_source',
    ];
    const signature = PREVIEW.slice(
      PREVIEW.indexOf('RETURNS TABLE('),
      PREVIEW.indexOf('LANGUAGE plpgsql'),
    );
    let cursor = -1;
    for (const col of existing) {
      const at = signature.indexOf(`${col} `);
      expect(at, `${col} must still be in the result`).toBeGreaterThan(cursor);
      cursor = at;
    }
    // Added, never renamed or reordered — the payroll screen reads these.
    expect(signature.indexOf('llc_unassigned')).toBeGreaterThan(cursor);
  });

  it('does not change how days are counted', () => {
    // Whether a scheduled-but-unconfirmed day should pay at all is a separate
    // decision. The schedule-board fallback and the day_source classification
    // are carried over unchanged.
    expect(PREVIEW).toContain("union all select sid, fid, wd, 'schedule'::text src from sched");
    expect(PREVIEW).toContain("when count(*) filter (where b.src='timecard') = count(*) then 'timecard'");
    expect(PREVIEW).toContain("when count(*) filter (where b.src='schedule') = count(*) then 'schedule'");
  });
});

describe('the close records loan installments where the preview charged them', () => {
  it('derives attachment from the preview itself rather than restating the ranking', () => {
    expect(PREVIEW).toContain('CREATE OR REPLACE FUNCTION public.get_period_loan_attachment(p_start date, p_end date)');
    expect(PREVIEW).toContain('from get_period_payout_preview(p_start, p_end) v');
    // Same ordering the preview uses for rn = 1: most days, ties by LLC code.
    expect(PREVIEW).toContain('order by x.sid, x.d desc, x.pl');
  });
});
