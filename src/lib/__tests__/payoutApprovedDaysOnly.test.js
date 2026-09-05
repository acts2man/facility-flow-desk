// ============================================================================
// A scheduled day with no signed time report pays zero — behind a flag.
//
// ── THE TWO DEFECTS ─────────────────────────────────────────────────────────
// get_period_payout_preview's day set is `tc UNION ALL sched`:
//
//   tc     approved, regular, non-time-off timecards
//   sched  schedule_assignment rows with NO timecard AT ALL behind them
//
//   1. `sched` makes the schedule BOARD the pay record. Nobody confirmed the
//      person was there. Measured read-only against production on 2026-09-05
//      for 08/22–09/04: 481 day-rows behind an approved report, 41 paid purely
//      off the board, worth $7,100.00.
//
//   2. A timecard that EXISTS but is not approved is in NEITHER branch: not in
//      `tc` (not approved) and not in `sched` (a timecard exists). The day pays
//      ZERO today, silently. All 8 such day-rows in 08/22–09/04 were scheduled
//      days whose only report was pending — Serupepeli Tuidekei 09/02 and
//      09/03, Emi Ucanibaravi 09/02, and five more on 09/04.
//
// ── WHAT WAS MEASURED, READ-ONLY, AGAINST PRODUCTION ────────────────────────
// The repo's suite has no Postgres, so the SQL assertions below are STRUCTURAL:
// they pin the clauses that encode the rule, and each one names the mistake it
// prevents. The BEHAVIOUR was verified by running the rewritten query read-only
// against production (project ntkmjjfjlipdqxkykrtw) on 2026-09-05:
//
//   FLAG OFF, 2026-08-22 – 2026-09-04 — IDENTICAL to the live function:
//     rows 60 → 60, rows differing on ANY column: 0
//     days 522 → 522   gross $91,380.00 → $91,380.00
//     loans $1,700.00 → $1,700.00   adjustments $671.19 → $671.19
//     net $90,351.19 → $90,351.19
//     new counts: 481 approved + 41 unconfirmed = 522, and 8 unapproved
//
//   FLAG ON, same period:
//     rows 60 → 60 — NOBODY disappears; old rows lost: 0
//     days 522 → 481 (= approved_days)   gross $91,380.00 → $84,280.00
//     loans and adjustments UNMOVED: $1,700.00 and $671.19
//
//   FLAG ON, 2026-09-05 – 2026-09-18 (a period still in flight, every day
//   projected): rows 46 → 46, days 76 → 0, 40 worker rows drop to 0 days and
//   all 40 stay on the screen; the 6 supplemental rows are unchanged, $671.19.
//
//   THE ORPHAN BRANCH, window 2026-09-03 – 2026-09-03: the live function
//   returns 44 rows and Serupepeli Tuidekei is not one of them. The rewrite
//   returns their row: 0 days, $0.00, unapproved_days 1, and the line
//   {date: 2026-09-03, home: "#11 Loving Legacy Senior Care II",
//    status: "pending"}.
//
// The pure JS helpers that read these rows ARE executed, below.
// ============================================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import {
  dayConfirmationTotals, rowConfirmationTone, payoutBlockReason,
  hasDayConfirmationIssues, isReportOnlyRow,
} from '@/lib/payoutDayConfirmation';

const MIGRATIONS = path.join(process.cwd(), 'supabase/migrations');
const read = (f) => fs.readFileSync(path.join(MIGRATIONS, f), 'utf8');

const SQL = read('20260905130000_payout_preview_approved_days_only.sql');
// The prose quotes clauses and names things this change leaves alone, so a
// "must not appear" assertion has to be about the CODE, not the comments.
const code = (sql) => sql.replace(/^\s*--.*$/gm, '');

// ── THE FLAG ────────────────────────────────────────────────────────────────

describe('the rule ships dark', () => {
  it('names one flag and seeds it OFF', () => {
    expect(SQL).toContain("VALUES ('payout_require_approved_timecard', 'off')");
    expect(SQL).toContain('ON CONFLICT (key) DO NOTHING');
  });

  it('reads OFF when the row is absent, blank or unreadable', () => {
    // coalesce(..., false) is the whole fail-safe: a missing row, RLS hiding
    // app_config, a typo in the value — every one of them lands on today's
    // behaviour rather than an unannounced payroll cut.
    expect(SQL).toMatch(
      /v_require boolean := coalesce\(\s*\n\s*\(select lower\(btrim\(c\.value\)\) in \('on','true','enforce','1','yes'\)/,
    );
    expect(SQL).toMatch(/where c\.key = 'payout_require_approved_timecard'\),\s*\n\s*false\);/);
  });

  it('returns the flag it actually used, so no screen has to read it again', () => {
    expect(SQL).toContain('require_approved  boolean');
  });
});

describe('the flag is a WEIGHT on the day, never a filter on the day set', () => {
  // This is the entire safety argument. Filtering `sched` out would change
  // which (worker, LLC) GROUPS exist, which would move primary_row, which would
  // move a loan or an adjustment onto a different company and flip a
  // supplemental line into an ordinary one. Weighting cannot.
  it('keeps every schedule row in the union and weights it 0', () => {
    expect(SQL).toContain("union all select sid, fid, wd, 'schedule'::text src,\n"
      + '                     case when v_require then 0 else 1 end from sched');
  });

  it('uses the flag in exactly one computation, and it is the weight', () => {
    // Every other mention just RETURNS it. If the flag ever appears in a where,
    // a join or a having, it has become a filter and the identity argument
    // above is void.
    const uses = code(SQL).split('\n').map((l) => l.trim())
      .filter((l) => /\bv_require\b/.test(l));
    expect(uses).toEqual([
      'v_require boolean := coalesce(',
      'case when v_require then 0 else 1 end from sched',
      'v_require',
      'v_require',
      'v_require',
    ]);
  });

  it('leaves the `sched` predicate itself byte-identical', () => {
    // If this drifts, "days the flag stops paying" and "days reported as
    // unconfirmed" stop being the same set.
    expect(SQL).toContain(
      'and not exists (select 1 from timecard t2\n'
      + '                      where t2.staff_id = sa.staff_id and t2.work_date = sa.service_date)',
    );
  });

  it('counts days as the weighted count, which with the flag off IS count(*)', () => {
    expect(SQL).toContain('count(*) filter (where b.paid = 1) d,');
  });

  it('sources day_source off the days that count, keeping the original three arms', () => {
    expect(SQL).toContain("when count(*) filter (where b.paid = 1 and b.src='timecard') = count(*) filter (where b.paid = 1) then 'timecard'");
    expect(SQL).toContain("when count(*) filter (where b.paid = 1 and b.src='schedule') = count(*) filter (where b.paid = 1) then 'schedule'");
    expect(SQL).toContain("else 'mixed' end as src");
  });
});

// ── THE THREE COUNTS ────────────────────────────────────────────────────────

describe('the three counts are counted, not inferred', () => {
  it('counts approved days straight off the timecard branch', () => {
    expect(SQL).toContain("count(*) filter (where b.src = 'timecard') ad,");
  });

  it('never derives approved days by subtracting unconfirmed from days', () => {
    // The moment those two are subtracted, a disagreement between them stops
    // being visible and starts being absorbed into a number nobody can check.
    expect(code(SQL)).not.toMatch(/r\.d\s*-\s*coalesce\(uc\.n/);
  });

  it('defines unconfirmed with the SAME predicate as the paying branch', () => {
    expect(SQL).toContain(
      'and not exists (select 1 from timecard t4\n'
      + '                      where t4.staff_id = sa.staff_id and t4.work_date = sa.service_date)',
    );
    // Same staff/facility joins `base` makes, so a row `base` drops is a day
    // this does not count either.
    expect(SQL).toContain('join facility f4 on f4.id = sa.facility_id');
    expect(SQL).toContain('join staff st4 on st4.id = sa.staff_id');
  });

  it('does NOT dedupe the unconfirmed COUNT — a split shift is paid twice today', () => {
    // The count is the money. Deduping it would under-report what the flag
    // stops paying by exactly the number of split shifts.
    expect(SQL).toContain('select x.usid, x.upl, count(*)::int n from unconf_src x group by x.usid, x.upl');
    // The LIST is deduped, because naming the same shift twice helps nobody.
    expect(SQL).toContain('unconf_day as (select distinct x.usid, x.upl, x.ud, x.uhome from unconf_src x)');
  });

  it('defines unapproved as a report that EXISTS and is pending or rejected', () => {
    expect(SQL).toContain("and t5.status in ('pending','rejected')");
  });

  it('never counts an approved or already-paid report as unapproved', () => {
    // 'paid' is a real timecard status (2,190 rows carry it). Counting it here
    // would report a settled period as blocked forever.
    const un = SQL.slice(SQL.indexOf('unappr_src as ('), SQL.indexOf('unappr as ('));
    expect(un).not.toContain("'approved'");
    expect(un).not.toContain("'paid'");
  });

  it('restricts unapproved to what WOULD have been a paid day', () => {
    // Same two filters `tc` applies. Time off and a non-regular pay code are
    // not days this preview pays, approved or not, so flagging them as money
    // being withheld would be a false alarm.
    expect(SQL).toContain('and coalesce(t5.is_time_off,false) = false');
    expect(SQL).toContain("and coalesce(t5.pay_code,'regular') = 'regular'");
  });

  it('names the home and the date on every line, not just a count', () => {
    expect(SQL).toContain("jsonb_build_object('date', d.ud, 'home', d.uhome)");
    expect(SQL).toContain("jsonb_build_object('date', x.nd, 'home', x.nhome, 'status', x.nstat)");
  });
});

// ── THE WORKER WITH NO ROW AT ALL ───────────────────────────────────────────

describe('a worker whose whole period is unapproved reports gets a row', () => {
  it('picks up exactly the (worker, company) pairs with no ranked row', () => {
    expect(SQL).toContain('and not exists (select 1 from ranked r2 where r2.sid = p.psid and r2.pl = p.ppl)');
  });

  it('carries ZERO in every money column, which is what makes it safe', () => {
    // It cannot move a subtotal, and it does not touch ranked, primary_row, ln,
    // adj or supp — so it cannot move an attachment either.
    const branch = SQL.slice(SQL.indexOf('  from orphan o'), SQL.indexOf('  union all\n\n  -- The SUPPLEMENTAL'));
    expect(SQL).toContain('  from orphan o\n  join staff st6 on st6.id = o.psid');
    expect(branch).not.toContain('ln.');
    expect(branch).not.toContain('adj.');
  });

  it('does not join the loan or adjustment CTEs into the orphan set', () => {
    const orphan = SQL.slice(SQL.indexOf('orphan as ('), SQL.indexOf('supp_src as ('));
    ['ln_att', 'adj_att', 'primary_row', 'supp'].forEach((cte) =>
      expect(orphan, `orphan must not read ${cte}`).not.toContain(cte));
  });
});

// ── WHAT MUST NOT MOVE ──────────────────────────────────────────────────────

describe('the supplemental branch is untouched', () => {
  it('still emits its note, both wordings', () => {
    expect(SQL).toContain("'Unapplied from the '");
    expect(SQL).toContain("' earlier pay periods, '");
    expect(SQL).toContain('pay it as its own transaction');
  });

  it('still selects the exact complement of what the join takes', () => {
    expect(SQL).toContain('a3.period_start < s');
    expect(SQL).toContain('or a3.period_end <> e');
    expect(SQL).toContain('or not exists (select 1 from primary_row p2 where p2.sid = a3.staff_id)');
    expect(SQL).toContain('and a3.period_start <= e');
  });

  it('carries 0 in all three new day counts', () => {
    // "a supplemental line has 0 days and must not be affected by any of this"
    const supp = SQL.slice(SQL.indexOf('  from supp x\n  join staff st3'));
    expect(SQL).toMatch(/x\.lines,\s*\n\s*0::bigint,\s*\n\s*0,\s*\n\s*'\[\]'::jsonb,\s*\n\s*0,\s*\n\s*'\[\]'::jsonb,/);
    expect(supp).toContain('join staff st3 on st3.id = x.asid');
  });
});

describe('the loan and adjustment attachment rules are preserved verbatim', () => {
  it('still attaches on (staff_id, llc_id) and still falls back to rn = 1', () => {
    expect(SQL).toContain('left join ranked      m on m.sid = x.asid and m.pl = x.allc');
    expect(SQL).toContain('left join ranked      m on m.sid = x.lsid and m.pl = x.lllc');
    expect(SQL).toContain('left join primary_row p on p.sid = x.asid');
    expect(SQL).toContain('(x.allc is null or m.pl is null) as unassigned');
  });

  it('still joins both totals on the llc as well as the worker', () => {
    expect(SQL).toContain('left join ln  on ln.lsid  = r.sid and ln.pl  = r.pl');
    expect(SQL).toContain('left join adj on adj.asid = r.sid and adj.pl = r.pl');
  });

  it('does not change a single loan rule — loans are a separate PR', () => {
    expect(SQL).toContain("where l.status='active'");
    expect(SQL).toContain('and not exists (select 1 from staff_loan_installment i');
    expect(code(SQL)).not.toMatch(/insert\s+into\s+staff_loan/i);
    expect(code(SQL)).not.toMatch(/update\s+staff_loan/i);
  });
});

describe('open_days is a different question and is left alone', () => {
  it('still counts already-passed scheduled days, in Pacific, per facility', () => {
    expect(SQL).toContain("v_today date := (now() at time zone 'America/Los_Angeles')::date");
    expect(SQL).toContain('and sa.service_date < v_today');
    expect(SQL).toContain("and sa.status <> 'cancelled'");
    expect(SQL).toContain("and t3.status in ('approved','paid')");
  });

  it('never derives a calendar date from a UTC clock — CLAUDE.md rule 10', () => {
    expect(code(SQL)).not.toMatch(/current_date|now\(\)::date|CURRENT_TIMESTAMP::date/i);
  });
});

describe('the function keeps its shape', () => {
  it('drops the old signature explicitly before creating', () => {
    // CREATE OR REPLACE cannot change a return type, and the return type gains
    // six columns.
    const dropAt = SQL.indexOf('DROP FUNCTION IF EXISTS public.get_period_payout_preview(date, date);');
    const createAt = SQL.indexOf('CREATE FUNCTION public.get_period_payout_preview(');
    expect(dropAt).toBeGreaterThan(-1);
    expect(createAt).toBeGreaterThan(dropAt);
    expect(SQL).not.toContain('CREATE OR REPLACE FUNCTION public.get_period_payout_preview(');
  });

  it('keeps every existing output column, in order, with its type', () => {
    // get_payout_runs and the payroll screens read these. Renaming, removing or
    // reordering one silently moves a money column.
    const existing = [
      'out_staff_id   uuid', 'worker         text', 'aka            text',
      'paying_llc     text', 'worked_at      text', 'days           bigint',
      'rate           numeric', 'gross          numeric', 'loan_deduction numeric',
      'adjustments    numeric', 'net_payout     numeric', 'payment_method text',
      'rate_missing   boolean', 'day_source     text', 'llc_unassigned boolean',
      'open_days      int', 'open_dates     date[]', 'supplemental      boolean',
      'supplemental_note text', 'adjustment_lines  jsonb',
    ];
    let cursor = -1;
    existing.forEach((col) => {
      const at = SQL.indexOf(col);
      expect(at, `${col} missing from the return type`).toBeGreaterThan(cursor);
      cursor = at;
    });
  });

  it('APPENDS the six new columns after adjustment_lines', () => {
    const after = SQL.indexOf('adjustment_lines  jsonb');
    let cursor = after;
    ['approved_days     bigint', 'unconfirmed_days  int', 'unconfirmed_lines jsonb',
      'unapproved_days   int', 'unapproved_lines  jsonb', 'require_approved  boolean',
    ].forEach((col) => {
      const at = SQL.indexOf(col);
      expect(at, `${col} not appended`).toBeGreaterThan(cursor);
      cursor = at;
    });
  });

  it('restores the ACL the DROP took away, exactly as it was', () => {
    expect(SQL).toContain(
      'GRANT EXECUTE ON FUNCTION public.get_period_payout_preview(date, date) TO anon, authenticated, service_role;',
    );
  });

  it('reloads PostgREST so the new columns are visible', () => {
    expect(SQL).toContain("NOTIFY pgrst, 'reload schema'");
  });
});

describe('nothing outside the brief is touched', () => {
  it('names no billing, timesheet-link, dispatch or issuer object', () => {
    ['accounting_invoice', 'accounting_payment', 'billing_profile', 'recurringBillingRun',
      'timesheet_link', 'dispatch_queue', 'contractor_payment', 'check_register',
    ].forEach((needle) => expect(code(SQL), `${needle} is out of scope`).not.toContain(needle));
  });

  it('writes nothing but the flag row', () => {
    const writes = code(SQL).match(/\b(insert into|update|delete from)\s+\w+/gi) || [];
    expect(writes.map((w) => w.toLowerCase().replace(/\s+/g, ' '))).toEqual(['insert into app_config']);
  });
});

// ── THE HELPERS THE SCREENS ACTUALLY RUN ────────────────────────────────────
//
// One fixture per case in the brief, in both flag states. Rows are shaped
// exactly as the function returns them.

const row = (over) => ({
  out_staff_id: 's1', worker: 'A Worker', paying_llc: 'LLC-0001', worked_at: '#1 Home',
  days: 0, rate: 200, gross: 0, loan_deduction: 0, adjustments: 0, net_payout: 0,
  supplemental: false, approved_days: 0, unconfirmed_days: 0, unconfirmed_lines: [],
  unapproved_days: 0, unapproved_lines: [], require_approved: false, ...over,
});

// A scheduled day with no report. OFF it is paid off the board; ON it is not.
const scheduledNoReport = (on) => row({
  out_staff_id: 'sched1', worker: 'Board Only',
  days: on ? 0 : 1, gross: on ? 0 : 200, net_payout: on ? 0 : 200,
  approved_days: 0, unconfirmed_days: 1, require_approved: on,
  unconfirmed_lines: [{ date: '2026-09-02', home: '#11 Loving Legacy Senior Care II' }],
});

// A pending report. Pays ZERO in BOTH states — the flag does not touch it.
const pendingReport = (on) => row({
  out_staff_id: 'pend1', worker: 'Serupepeli Tuidekei', worked_at: null,
  days: 0, gross: 0, net_payout: 0, approved_days: 0, unapproved_days: 1,
  require_approved: on,
  unapproved_lines: [{ date: '2026-09-03', home: '#11 Loving Legacy Senior Care II', status: 'pending' }],
});

const rejectedReport = (on) => row({
  out_staff_id: 'rej1', worker: 'Rejected Once', worked_at: null,
  days: 0, gross: 0, net_payout: 0, unapproved_days: 1, require_approved: on,
  unapproved_lines: [{ date: '2026-09-04', home: '#8 Golden Residence Senior Care', status: 'rejected' }],
});

const approvedReport = (on) => row({
  out_staff_id: 'appr1', worker: 'Signed And Approved',
  days: 2, gross: 400, net_payout: 400, approved_days: 2, require_approved: on,
});

// Two homes, one worker: the preview is one row per (worker, paying LLC), so
// two companies is two rows and both carry their own days.
const twoHomes = (on) => [
  row({ out_staff_id: 'two1', worker: 'Two Homes', paying_llc: 'LLC-0001', worked_at: '#1 Home A',
    days: 1, gross: 200, net_payout: 200, approved_days: 1, require_approved: on }),
  row({ out_staff_id: 'two1', worker: 'Two Homes', paying_llc: 'LLC-0002', worked_at: '#2 Home B',
    days: on ? 0 : 1, gross: on ? 0 : 200, net_payout: on ? 0 : 200,
    approved_days: 0, unconfirmed_days: 1, require_approved: on,
    unconfirmed_lines: [{ date: '2026-09-01', home: '#2 Home B' }] }),
];

const supplemental = (on) => row({
  out_staff_id: 'supp1', worker: 'Owed From Before', worked_at: null,
  days: 0, rate: null, gross: 0, adjustments: 26.96, net_payout: 26.96,
  supplemental: true, supplemental_note: 'Unapplied from the 08/22-09/04 pay period.',
  require_approved: on,
});

describe.each([
  ['flag OFF', false],
  ['flag ON', true],
])('the counts a screen reads — %s', (_label, on) => {
  const rows = [
    scheduledNoReport(on), pendingReport(on), rejectedReport(on),
    approvedReport(on), ...twoHomes(on), supplemental(on),
  ];
  const totals = dayConfirmationTotals(rows);

  it('reports the flag it was given', () => {
    expect(totals.requireApproved).toBe(on);
  });

  it('counts approved days the same either way — the flag never touches them', () => {
    expect(totals.approvedDays).toBe(3); // 2 approved + 1 of the two-home pair
  });

  it('counts unconfirmed and unapproved days the same either way', () => {
    // The whole point of shipping dark: the counts are computed and returned in
    // BOTH states. Only what is PAID changes.
    expect(totals.unconfirmedDays).toBe(2);
    expect(totals.unapprovedDays).toBe(2);
  });

  it('moves only the paid total', () => {
    expect(totals.totalDays).toBe(on ? 3 : 5);
  });

  it('names every unconfirmed and unapproved day by worker, home and date', () => {
    expect(totals.unconfirmed.map((u) => [u.worker, u.home, u.date])).toEqual([
      ['Two Homes', '#2 Home B', '2026-09-01'],
      ['Board Only', '#11 Loving Legacy Senior Care II', '2026-09-02'],
    ]);
    expect(totals.unapproved.map((u) => [u.worker, u.home, u.date, u.status])).toEqual([
      ['Serupepeli Tuidekei', '#11 Loving Legacy Senior Care II', '2026-09-03', 'pending'],
      ['Rejected Once', '#8 Golden Residence Senior Care', '2026-09-04', 'rejected'],
    ]);
  });

  it('a supplemental row contributes nothing to any of the three counts', () => {
    const only = dayConfirmationTotals([supplemental(on)]);
    expect(only).toMatchObject({
      totalDays: 0, approvedDays: 0, unconfirmedDays: 0, unapprovedDays: 0,
    });
    expect(only.unconfirmed).toEqual([]);
    expect(only.unapproved).toEqual([]);
  });

  it('tones each row by what is wrong with it', () => {
    expect(rowConfirmationTone(scheduledNoReport(on))).toBe('unconfirmed');
    expect(rowConfirmationTone(pendingReport(on))).toBe('unapproved');
    expect(rowConfirmationTone(rejectedReport(on))).toBe('unapproved');
    expect(rowConfirmationTone(approvedReport(on))).toBe('clear');
    expect(rowConfirmationTone(supplemental(on))).toBe('clear');
  });

  it('flags that there is something to look at', () => {
    expect(hasDayConfirmationIssues(totals)).toBe(true);
    expect(hasDayConfirmationIssues(dayConfirmationTotals([approvedReport(on)]))).toBe(false);
  });
});

describe('what may stop a payout run', () => {
  it('NEVER blocks with the flag off, however bad the period looks', () => {
    const rows = [scheduledNoReport(false), pendingReport(false), rejectedReport(false)];
    expect(payoutBlockReason(dayConfirmationTotals(rows))).toBeNull();
  });

  it('blocks with the flag on, and says how many days and what to do', () => {
    const reason = payoutBlockReason(dayConfirmationTotals([scheduledNoReport(true)]));
    expect(reason).toContain('1 scheduled day has no signed time report');
    expect(reason).toContain('would pay nothing');
    expect(reason).toContain('schedule board');
  });

  it('pluralises the count rather than saying "1 days"', () => {
    const rows = [scheduledNoReport(true), ...twoHomes(true)];
    expect(payoutBlockReason(dayConfirmationTotals(rows))).toContain('2 scheduled days have');
  });

  it('does NOT block on a report that is merely waiting for a supervisor', () => {
    // It pays zero either way, the fix is one approval on a report that already
    // exists, and holding a whole company's payroll for it punishes everybody
    // else on the run. It is reported in amber, every time.
    const rows = [pendingReport(true), rejectedReport(true), approvedReport(true)];
    const totals = dayConfirmationTotals(rows);
    expect(totals.unapprovedDays).toBe(2);
    expect(payoutBlockReason(totals)).toBeNull();
  });

  it('does not block a clean period, or an empty one', () => {
    expect(payoutBlockReason(dayConfirmationTotals([approvedReport(true)]))).toBeNull();
    expect(payoutBlockReason(dayConfirmationTotals([]))).toBeNull();
  });

  it('survives rows that predate the new columns entirely', () => {
    // A cached response, or a client talking to a database where the migration
    // has not been applied yet. Missing counts must read as zero and the run
    // must not be blocked by an undefined.
    const legacy = [{ out_staff_id: 'x', worker: 'Old Row', days: 4, net_payout: 800 }];
    const totals = dayConfirmationTotals(legacy);
    expect(totals).toMatchObject({
      totalDays: 4, approvedDays: 0, unconfirmedDays: 0, unapprovedDays: 0,
      requireApproved: false,
    });
    expect(payoutBlockReason(totals)).toBeNull();
  });
});

describe('the report-only row is never offered as something to pay', () => {
  // The row the orphan branch emits: zero days, zero money, no home, and a
  // reason. Rendering it as a $0.00 payable would invite somebody to record a
  // payment against a worker the run is paying nothing.
  it('recognises it by its shape, which IS its definition', () => {
    expect(isReportOnlyRow(pendingReport(false))).toBe(true);
    expect(isReportOnlyRow(rejectedReport(true))).toBe(true);
  });

  it('is not confused with a supplemental line', () => {
    // A supplemental row also has 0 days and no home, but it carries MONEY and
    // is paid as its own transaction. Blanking its amount would hide it.
    expect(isReportOnlyRow(supplemental(false))).toBe(false);
    expect(isReportOnlyRow(supplemental(true))).toBe(false);
  });

  it('is not confused with an ordinary worker row', () => {
    expect(isReportOnlyRow(approvedReport(false))).toBe(false);
    expect(isReportOnlyRow(scheduledNoReport(false))).toBe(false);
    // With the flag ON a scheduled-only row drops to 0 days — but it still
    // names its home, and it is still a row the run knows about.
    expect(isReportOnlyRow(scheduledNoReport(true))).toBe(false);
  });

  it('is not a row with nothing outstanding at all', () => {
    expect(isReportOnlyRow(row({ days: 0, worked_at: null }))).toBe(false);
    expect(isReportOnlyRow(null)).toBe(false);
    expect(isReportOnlyRow(undefined)).toBe(false);
  });
});
