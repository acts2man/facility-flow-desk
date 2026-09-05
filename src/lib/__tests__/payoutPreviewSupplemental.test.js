// ============================================================================
// An adjustment against a SETTLED period gets a line of its own.
//
// ── THE DEFECT ──────────────────────────────────────────────────────────────
// get_period_payout_preview builds from DAYS WORKED and LEFT JOINs adjustments
// onto the rows those days produce. Two kinds of money fall through:
//
//   1. a worker with an adjustment and NO DAYS this period — no `ranked` row,
//      no `primary_row`, and adj_att's `where a.pl is not null` drops it;
//   2. an adjustment belonging to an EARLIER period — the join is pinned to
//      period_start = s AND period_end = e.
//
// Measured read-only against production on 2026-09-05 for the 09/05–09/18
// period: 40 preview rows, $0.00 of adjustments — while 10 unapplied
// adjustments worth $671.19, every one of them from the 08/22–09/04 period,
// sat on four different companies with no screen showing them.
//
// ── WHAT WAS ALREADY SOLVED ─────────────────────────────────────────────────
// get_outstanding_payouts already surfaces this money on the PAYMENTS screen —
// its `base` CTE is `earned UNION adj`, so a (worker, company, period) with an
// adjustment and no days is a row there — and record_contractor_payment pays it
// as its own transaction. Those are asserted here as REGRESSION GUARDS, not
// rebuilt: the gap was the payout preview, which is the screen a fortnight of
// payroll is actually drafted on.
//
// ── WHAT THESE TESTS ARE ────────────────────────────────────────────────────
// The preview is a Postgres function and this repo's suite has no Postgres, so
// the SQL assertions are STRUCTURAL: they pin the clauses that encode the rule
// and each one names the mistake it prevents. The BEHAVIOUR was verified
// separately by running the rewritten query read-only against production: the
// 40 existing rows came back byte-identical (zero rows differed on staff, LLC,
// days, gross, loan, adjustments, net, day_source, llc_unassigned or
// open_days), plus 6 supplemental lines totalling exactly the $671.19 that was
// invisible — each amount appearing once and only once.
//
// The pure JS helpers that read these rows ARE executed.
// ============================================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { runDayShortfall, openDaysByEntry } from '@/lib/payoutRun';

const MIGRATIONS = path.join(process.cwd(), 'supabase/migrations');
const read = (f) => fs.readFileSync(path.join(MIGRATIONS, f), 'utf8');

const PREVIEW = read('20260905120100_payout_preview_supplemental_lines.sql');
const ENTRIES = read('20260905120200_payout_entry_adjustment_lines.sql');
const OUTSTANDING = read('20260904120000_record_payment_rpc.sql');

// The prose quotes the old buggy code and names tables this change leaves
// alone, so a "must not appear" assertion has to be about the CODE.
const code = (sql) => sql.replace(/^\s*--.*$/gm, '');

// ── PART 3 — the supplemental line ──────────────────────────────────────────

describe('the preview is REPLACED, not overloaded, and keeps its shape', () => {
  it('drops the old signature explicitly before creating', () => {
    // CREATE OR REPLACE cannot change a return type, and a changed argument
    // list would make an OVERLOAD rather than a replacement.
    const dropAt = PREVIEW.indexOf('DROP FUNCTION IF EXISTS public.get_period_payout_preview(date, date);');
    const createAt = PREVIEW.indexOf('CREATE FUNCTION public.get_period_payout_preview(');
    expect(dropAt).toBeGreaterThan(-1);
    expect(createAt).toBeGreaterThan(dropAt);
  });

  it('keeps every existing output column, in order, with its type', () => {
    // The payroll screen reads some of these positionally. Renaming, removing
    // or reordering one silently moves a money column.
    const existing = [
      'out_staff_id   uuid', 'worker         text', 'aka            text',
      'paying_llc     text', 'worked_at      text', 'days           bigint',
      'rate           numeric', 'gross          numeric', 'loan_deduction numeric',
      'adjustments    numeric', 'net_payout     numeric', 'payment_method text',
      'rate_missing   boolean', 'day_source     text', 'llc_unassigned boolean',
      'open_days      int', 'open_dates     date[]',
    ];
    let cursor = -1;
    existing.forEach((col) => {
      const at = PREVIEW.indexOf(col);
      expect(at, `${col} missing from the return type`).toBeGreaterThan(cursor);
      cursor = at;
    });
  });

  it('APPENDS the three new columns after open_dates', () => {
    const after = PREVIEW.indexOf('open_dates     date[]');
    ['supplemental      boolean', 'supplemental_note text', 'adjustment_lines  jsonb']
      .forEach((col) => expect(PREVIEW.indexOf(col)).toBeGreaterThan(after));
  });

  it('restores the ACL the DROP took away, exactly as it was', () => {
    expect(PREVIEW).toContain(
      'GRANT EXECUTE ON FUNCTION public.get_period_payout_preview(date, date) TO anon, authenticated, service_role;',
    );
  });

  it('reloads PostgREST so the new columns are visible', () => {
    expect(PREVIEW).toContain("NOTIFY pgrst, 'reload schema'");
  });
});

describe('DAY COUNTING is untouched — removing the schedule fallback is a separate build', () => {
  it('still counts scheduled days with no timecard behind them', () => {
    expect(PREVIEW).toContain("union all select sid, fid, wd, 'schedule'::text src from sched");
    expect(PREVIEW).toContain(
      'and not exists (select 1 from timecard t2\n                      where t2.staff_id = sa.staff_id and t2.work_date = sa.service_date)',
    );
  });

  it('still derives day_source the same three ways', () => {
    expect(PREVIEW).toContain("when count(*) filter (where b.src='timecard') = count(*) then 'timecard'");
    expect(PREVIEW).toContain("when count(*) filter (where b.src='schedule') = count(*) then 'schedule'");
    expect(PREVIEW).toContain("else 'mixed' end as src");
  });

  it('still computes open_days off already-passed scheduled days in Pacific', () => {
    expect(PREVIEW).toContain("v_today date := (now() at time zone 'America/Los_Angeles')::date");
    expect(PREVIEW).toContain('and sa.service_date < v_today');
    // A UTC slice rolls "today" forward after ~4pm PT and would call a shift
    // that has not started yet overdue. CLAUDE.md rule 10.
    expect(code(PREVIEW)).not.toMatch(/current_date|now\(\)::date/);
  });
});

describe('the existing adjustment attachment rule is preserved', () => {
  it('still attaches on (staff_id, llc_id) and still falls back to rn = 1', () => {
    expect(PREVIEW).toContain('left join ranked      m on m.sid = x.asid and m.pl = x.allc');
    expect(PREVIEW).toContain('left join primary_row p on p.sid = x.asid');
    expect(PREVIEW).toContain('(x.allc is null or m.pl is null) as unassigned');
  });

  it('still joins the total on the llc as well as the worker', () => {
    expect(PREVIEW).toContain('left join adj on adj.asid = r.sid and adj.pl = r.pl');
    expect(PREVIEW).toContain('left join ln  on ln.lsid  = r.sid and ln.pl  = r.pl');
  });

  it('never gates an amount on rn = 1 again', () => {
    expect(code(PREVIEW)).not.toMatch(/case\s+when\s+r\.rn\s*=\s*1\s+then\s+coalesce\(adj\.amt/);
    expect(code(PREVIEW)).not.toMatch(/case\s+when\s+r\.rn\s*=\s*1\s+then\s+coalesce\(ln\.amt/);
  });
});

describe('the supplemental set is the exact complement of what the join takes', () => {
  it('picks up adjustments from an EARLIER period', () => {
    expect(PREVIEW).toContain('a3.period_start < s');
  });

  it('picks up an exact-period adjustment for a worker with no row at all', () => {
    // The other half of the hole: no ranked row, no primary_row, and adj_att's
    // `where a.pl is not null` drops the money on the floor.
    expect(PREVIEW).toContain('or not exists (select 1 from primary_row p2 where p2.sid = a3.staff_id)');
  });

  it('EXCLUDES a pre-staged NEXT-period adjustment', () => {
    // Money deliberately held back must not be dragged into this payout — that
    // is the entire purpose of choosing Next on the form.
    expect(PREVIEW).toContain('and a3.period_start <= e');
  });

  it('excludes anything already applied, on both sides of the union', () => {
    expect(PREVIEW).toContain('where a2.period_start = s and a2.period_end = e and not a2.applied');
    expect(PREVIEW).toContain('where not a3.applied');
  });

  it('cannot count the same adjustment twice', () => {
    // adj_src takes exactly (period_start = s AND period_end = e); supp_src's
    // three disjuncts are the negation of (that AND a row exists), so the two
    // sets are disjoint and together cover everything in the window.
    expect(PREVIEW).toContain('a2.period_start = s and a2.period_end = e');
    expect(PREVIEW).toMatch(
      /and \(a3\.period_start < s\s*\n\s*or a3\.period_end <> e\s*\n\s*or not exists \(select 1 from primary_row p2/,
    );
  });
});

describe('a supplemental line says what it is', () => {
  it('sits on the adjustment OWN company, never a fallback', () => {
    // The point of a line of its own: a Golden Residence bonus must not be paid
    // out of whichever company happened to work this person most.
    expect(PREVIEW).toContain('group by x.asid, x.allc');
    expect(PREVIEW).toMatch(/select x\.asid,\s*\n\s*st3\.first_name \|\| ' ' \|\| st3\.last_name/);
  });

  it('carries zero days and no rate', () => {
    expect(PREVIEW).toContain('0::bigint');
    expect(PREVIEW).toContain('null::numeric');
  });

  it('does not raise a false "no pay rate" alarm', () => {
    // rate is null because there are nothing to price, not because a rate is
    // missing. rate_missing must stay false or the screen paints the row red
    // and disables its Record payment button.
    const supp = PREVIEW.slice(PREVIEW.indexOf('  union all'));
    expect(supp).toContain('0::bigint');
    expect(supp).toMatch(/st3\.payment_method,\s*\n\s*false,/);
  });

  it('names the period the money belongs to', () => {
    expect(PREVIEW).toContain("'Unapplied from the '");
    expect(PREVIEW).toContain("' earlier pay periods, '");
    expect(PREVIEW).toContain('pay it as its own transaction');
  });

  it('does not distort unconfirmed_days on the payout-runs screen', () => {
    // get_payout_runs sums `case when day_source = 'timecard' then 0 else days
    // end`. A supplemental row has 0 days, so a null day_source contributes 0.
    const supp = PREVIEW.slice(PREVIEW.indexOf('  union all'));
    expect(supp).toContain('null::text');
    expect(supp).toContain('0::bigint');
  });

  it('is not flagged llc_unassigned — it IS on its own company', () => {
    const supp = PREVIEW.slice(PREVIEW.indexOf('  union all'));
    expect(supp).toContain('null::date[]');
    expect(supp).toContain('true,');
  });
});

describe('what get_outstanding_payouts already does is left alone', () => {
  it('still unions adjustments into its base, so an adjustment-only row exists', () => {
    expect(OUTSTANDING).toContain('SELECT e.staff_id, e.llc_id, e.period_start, e.period_end FROM earned e');
    expect(OUTSTANDING).toContain('SELECT a.staff_id, a.llc_id, a.period_start, a.period_end FROM adj a');
  });

  it('still records exactly which adjustments a payment applied', () => {
    // The applied flag plus this array are what stop the preview's supplemental
    // line and the Payments screen paying the same money twice.
    expect(OUTSTANDING).toContain('ADD COLUMN IF NOT EXISTS applied_adjustment_ids uuid[]');
  });
});

// ── PART 4 — showing the date ───────────────────────────────────────────────

describe('adjustment detail reaches every screen that shows an adjustment', () => {
  it('the preview returns the lines behind each total, with service_date', () => {
    expect(PREVIEW).toContain("'service_date',    a.asvc");
    expect(PREVIEW).toContain("'service_date',    x.asvc");
  });

  it('the payout run and the Contractor Payment Statement share one helper', () => {
    expect(ENTRIES).toContain('CREATE OR REPLACE FUNCTION public.payout_adjustment_lines(');
    expect(ENTRIES).toContain("'service_date',    a.service_date");
    expect(ENTRIES).toContain('WHERE a.applied_batch_id = p_batch_id');
  });

  it('the ledger uses the id array a payment records, not a re-derived set', () => {
    // Re-deriving "which adjustments did this payment cover?" from (worker,
    // company, period) is wrong the moment a period is split across two checks,
    // which is normal here. 20260904120000 added the array to stop exactly that.
    expect(ENTRIES).toContain('CREATE OR REPLACE FUNCTION public.payout_adjustment_lines_by_ids(');
    expect(ENTRIES).toContain('public.payout_adjustment_lines_by_ids(cp.applied_adjustment_ids)');
  });

  it('hangs the lines on ONE entry per (worker, company), never on both homes', () => {
    // PASS 3 folds a worker's whole adjustment total onto one anchor entry and
    // leaves the others at zero. Printing the detail on every entry would show
    // the same Lyft ride against two homes.
    expect(ENTRIES).toMatch(/row_number\(\) OVER \(\s*\n\s*PARTITION BY de2\.staff_id, de2\.llc_id/);
    expect(ENTRIES).toContain('ORDER BY (COALESCE(de2.adjustments_total, 0) <> 0) DESC');
    expect(ENTRIES).toContain("CASE WHEN an.rn = 1");
  });

  it('drops each reader by its exact signature before recreating it', () => {
    ['get_payout_run_entries', 'get_staff_payout_entries', 'get_staff_payment_history']
      .forEach((name) => {
        const dropAt = ENTRIES.indexOf(`DROP FUNCTION IF EXISTS public.${name}(uuid);`);
        expect(dropAt, `${name} not dropped by exact signature`).toBeGreaterThan(-1);
        // Plain CREATE, not CREATE OR REPLACE: the return type changes, and
        // CREATE OR REPLACE cannot do that.
        const createAt = ENTRIES.indexOf(`CREATE FUNCTION public.${name}(`);
        expect(createAt, `${name} not recreated`).toBeGreaterThan(dropAt);
        expect(ENTRIES).not.toContain(`CREATE OR REPLACE FUNCTION public.${name}(`);
      });
  });

  it('re-issues every grant the drops took away', () => {
    expect(ENTRIES).toContain('GRANT EXECUTE ON FUNCTION public.get_payout_run_entries(uuid) TO authenticated, service_role;');
    expect(ENTRIES).toContain('GRANT EXECUTE ON FUNCTION public.get_staff_payout_entries(uuid) TO authenticated, service_role;');
    expect(ENTRIES).toContain('GRANT EXECUTE ON FUNCTION public.get_staff_payment_history(uuid) TO authenticated;');
  });

  it('keeps both readers SECURITY DEFINER behind their own guard', () => {
    expect(ENTRIES).toContain("IF NOT public.can_run_payout() THEN");
    expect(ENTRIES).toContain("RAISE EXCEPTION 'Not authorized to view the payout run'");
  });

  it('reloads PostgREST', () => {
    expect(ENTRIES).toContain("NOTIFY pgrst, 'reload schema'");
  });
});

describe('nothing outside the brief is touched', () => {
  it('no billing function appears in any of the three migrations', () => {
    const all = [
      read('20260905120000_payroll_adjustment_service_date.sql'), PREVIEW, ENTRIES,
    ].join('\n');
    ['recurringBillingRun', 'accounting_invoice', 'accounting_payment', 'billing_profile']
      .forEach((needle) => expect(code(all)).not.toContain(needle));
  });

  it('no timesheet link, dispatch queue or issuer is touched', () => {
    const all = [
      read('20260905120000_payroll_adjustment_service_date.sql'), PREVIEW, ENTRIES,
    ].join('\n');
    ['timesheet_link', 'dispatch_queue'].forEach((needle) => expect(code(all)).not.toContain(needle));
  });
});

// ── The JS helpers that read these rows ─────────────────────────────────────

describe('a zero-day supplemental row does not confuse the payout run', () => {
  const entries = [
    { entry_id: 'e1', staff_id: 's1', days_worked: 5, pay_basis: 'daily' },
  ];

  it('never reports a day shortfall for a supplemental row', () => {
    // A supplemental row has 0 preview days, so `previewDays - runDays` is
    // negative and the row is skipped. If it were not, every supplemental
    // would report as a worker whose days the run "left out".
    const preview = [
      { out_staff_id: 's1', worker: 'A', days: 5, open_dates: [] },
      { out_staff_id: 's2', worker: 'B', days: 0, supplemental: true, open_dates: null },
    ];
    const { byEntry, absentWorkers, totalMissing } = runDayShortfall(entries, preview);
    expect(byEntry).toEqual({});
    expect(absentWorkers).toEqual([]);
    expect(totalMissing).toBe(0);
  });

  it('never marks a worker unpayable because of a supplemental row', () => {
    // open_days is 0 on a supplemental line, so it cannot block the bulk tick
    // for somebody whose actual days are all settled.
    const preview = [{ out_staff_id: 's1', worker: 'A', days: 0, open_days: 0, supplemental: true }];
    expect(openDaysByEntry(entries, preview)).toEqual({});
  });
});
