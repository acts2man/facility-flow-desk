// ============================================================================
// #754's payment context and this branch's day confirmation COMPOSE.
//
// Both features write into the same two components — PayoutPreviewPanel and
// PayoutRunDetail — and into the same two cells of the same row. #754 landed
// and was published while this branch was being reworked, so the merge had to
// keep both, and there are two ways it could quietly have kept only one:
//
//   1. THE GATE. #754's override sentence renders in the Worked At cell, whose
//      guard this branch widened from `supp ? … :` to `supp || reportOnly ? … :`.
//      If a real worker's row were ever report-only, the sentence would vanish.
//
//   2. THE COUNT. #754's "Also paid by … — N payments owed" is built by walking
//      the preview rows for a worker. This branch ADDS ROWS: a zero-money
//      report-only row for a worker whose whole period at a company is
//      unapproved reports. Counted, it would name a company that owes nothing
//      and say "2 payments owed" when one is.
//
// The repo has no DOM harness (vitest environment is "node"), so these tests
// pin the PREDICATES the two features share, on the real row shapes the live
// preview returns, plus a source-level check that both blocks are still in the
// components. The acceptance rows are the ones #754 was accepted on, read out
// of production on 2026-09-07.
// ============================================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { isReportOnlyRow, rowConfirmationTone } from '@/lib/payoutDayConfirmation';
import { overrideMap, overrideExplanation, homeList, llcNamer } from '@/lib/paymentDecisions';

const ROOT = process.cwd();
const PANEL = fs.readFileSync(path.join(ROOT, 'src/components/scheduling/PayoutPreviewPanel.jsx'), 'utf8');
const RUN = fs.readFileSync(path.join(ROOT, 'src/components/payroll/PayoutRunDetail.jsx'), 'utf8');

// ── The live rows, 2026-09-07 ───────────────────────────────────────────────

const SERA_ID = '84927249-cebb-4c5c-bcbd-e35cadf1ea67';
// One row, and her paying company IS her override — that is what makes the
// sentence render at all.
const SERA_ROW = {
  out_staff_id: SERA_ID, worker: 'Sera Nakalevu', paying_llc: 'LLC-0004',
  worked_at: '#14 Vita Bella Elderly Care, #23 Vita Bella Elderly Care III',
  days: 14, net_payout: 2300, day_source: 'timecard', supplemental: false,
  approved_days: 14, unconfirmed_days: 0, unapproved_days: 0,
  unconfirmed_lines: [], unapproved_lines: [], require_approved: false,
};

const TORIKA_ID = 'torika-cowa';
const TORIKA_ROWS = [
  { out_staff_id: TORIKA_ID, worker: 'Torika Cowa', paying_llc: 'LLC-0004',
    worked_at: '#21 Golden Legacy Elderly Care', days: 2, net_payout: 299.09,
    supplemental: false, approved_days: 2, unconfirmed_days: 0, unapproved_days: 0,
    unconfirmed_lines: [], unapproved_lines: [], require_approved: false },
  { out_staff_id: TORIKA_ID, worker: 'Torika Cowa', paying_llc: 'LLC-0009',
    worked_at: '#11 Loving Legacy Senior Care II', days: 5, net_payout: 800,
    supplemental: false, approved_days: 5, unconfirmed_days: 0, unapproved_days: 0,
    unconfirmed_lines: [], unapproved_lines: [], require_approved: false },
];

// What this branch adds, and what #754's counter must ignore: zero days, zero
// money, no home, something outstanding. Mereoni Rakula on 2026-09-05 is the
// live instance.
const REPORT_ONLY_ROW = {
  out_staff_id: TORIKA_ID, worker: 'Torika Cowa', paying_llc: 'LLC-0012',
  worked_at: null, days: 0, net_payout: 0, supplemental: false,
  approved_days: 0, unconfirmed_days: 0, unapproved_days: 1,
  unapproved_lines: [{ date: '2026-09-08', home: '#14 Vita Bella Elderly Care', status: 'pending' }],
  unconfirmed_lines: [], require_approved: false,
};

const LLCS = [
  { llc_id: 'LLC-0004', name: 'Diana Garcia (Sole Proprietor)', dba_name: 'Golden Legacy Senior Care' },
  { llc_id: 'LLC-0009', name: 'Loving Legacy Senior Care LLC', dba_name: null },
  { llc_id: 'LLC-0012', name: 'Vita Bella LLC', dba_name: null },
];

// The two component expressions, mirrored so the composition is executable.
const companiesByWorker = (rows) => {
  const m = new Map();
  rows.forEach((r) => {
    if (r.supplemental || isReportOnlyRow(r)) return;
    const id = r.out_staff_id || r.staff_id;
    if (!m.has(id)) m.set(id, []);
    m.get(id).push({ llc: r.paying_llc, days: Number(r.days) || 0 });
  });
  return m;
};
const othersFor = (rows, row) =>
  (companiesByWorker(rows).get(row.out_staff_id) || []).filter((c) => c.llc !== row.paying_llc);

// ── #754 ACCEPTANCE 1 — the override sentence, Sera Nakalevu ────────────────

describe('the override sentence still renders for Sera Nakalevu', () => {
  const overrides = overrideMap([{ id: SERA_ID, payout_llc_override: 'LLC-0004' }]);
  const overrideLlc = overrides.get(SERA_ID);

  it('is not swallowed by the report-only gate this branch added', () => {
    // THE regression risk. Her row has days and homes, so the Worked At cell
    // takes the normal branch and the sentence renders.
    expect(isReportOnlyRow(SERA_ROW)).toBe(false);
    expect(!!SERA_ROW.supplemental).toBe(false);
  });

  it('still resolves as overridden — company equals her override', () => {
    expect(!!overrideLlc && overrideLlc === SERA_ROW.paying_llc).toBe(true);
  });

  it('still produces the sentence, naming the company and both homes', () => {
    const text = overrideExplanation({
      workerName: SERA_ROW.worker, overrideLlcId: overrideLlc,
      llcLabelFor: llcNamer(LLCS), homes: homeList(SERA_ROW.worked_at),
    });
    expect(text).toContain('Sera Nakalevu is always paid by');
    expect(text).toContain('whichever home the work was at');
    expect(text).toContain('#14 Vita Bella Elderly Care');
    expect(text).toContain('#23 Vita Bella Elderly Care III');
  });

  it('is not tinted or chipped by this branch — she has nothing outstanding', () => {
    expect(rowConfirmationTone(SERA_ROW)).toBe('clear');
  });

  it('the block is still in both components, behind the widened gate', () => {
    expect(PANEL).toContain('<OverrideNote compact text={overrideExplanation({');
    expect(PANEL).toContain('{supp || reportOnly ? (');
    expect(RUN).toContain('<OverrideNote compact text={ctx.overrideText} />');
  });
});

// ── #754 ACCEPTANCE 2 — the two-company box, Torika Cowa ────────────────────

describe('the two-company box still renders for Torika Cowa', () => {
  it('sees both of her companies, with their day counts', () => {
    expect(companiesByWorker(TORIKA_ROWS).get(TORIKA_ID)).toEqual([
      { llc: 'LLC-0004', days: 2 },
      { llc: 'LLC-0009', days: 5 },
    ]);
  });

  it('names the OTHER company on each of her rows', () => {
    expect(othersFor(TORIKA_ROWS, TORIKA_ROWS[0])).toEqual([{ llc: 'LLC-0009', days: 5 }]);
    expect(othersFor(TORIKA_ROWS, TORIKA_ROWS[1])).toEqual([{ llc: 'LLC-0004', days: 2 }]);
    // "— 2 payments owed, one per company."
    expect(othersFor(TORIKA_ROWS, TORIKA_ROWS[0]).length + 1).toBe(2);
  });

  it('a REPORT-ONLY row does not invent a third company owing nothing', () => {
    // The compose bug this merge had to avoid: counted, it would read
    // "Also paid by Vita Bella LLC (0 days) — 3 payments owed" for a company
    // that owes nothing at all.
    const withOrphan = [...TORIKA_ROWS, REPORT_ONLY_ROW];
    expect(isReportOnlyRow(REPORT_ONLY_ROW)).toBe(true);
    expect(companiesByWorker(withOrphan).get(TORIKA_ID)).toEqual([
      { llc: 'LLC-0004', days: 2 },
      { llc: 'LLC-0009', days: 5 },
    ]);
    expect(othersFor(withOrphan, TORIKA_ROWS[0]).length + 1).toBe(2);
  });

  it('but a zero-day row that is genuinely OWED money still counts', () => {
    // Excluded by isReportOnlyRow, never by `days > 0`: under the flag a worker
    // can have no approved days and still be owed an adjustment there.
    const owedButNoDays = {
      ...REPORT_ONLY_ROW, paying_llc: 'LLC-0012', worked_at: null,
      days: 0, net_payout: 40, unapproved_days: 0, unapproved_lines: [],
    };
    expect(isReportOnlyRow(owedButNoDays)).toBe(false);
    expect(othersFor([...TORIKA_ROWS, owedButNoDays], TORIKA_ROWS[0]))
      .toEqual([{ llc: 'LLC-0009', days: 5 }, { llc: 'LLC-0012', days: 0 }]);
  });

  it('the block is still in both components, behind the same guard', () => {
    expect(PANEL).toContain('Also paid by {otherCompanies.map(');
    expect(PANEL).toContain('payments owed, one per company.');
    expect(RUN).toContain('Also owed by {ctx.others.map(');
    expect(PANEL).toContain('if (r.supplemental || isReportOnlyRow(r)) return;');
    expect(RUN).toContain('if (r.supplemental || isReportOnlyRow(r) || r.paying_llc === llcId) return;');
  });
});

// ── Both features on ONE row ────────────────────────────────────────────────

describe('a worker can carry both at once, and both are shown', () => {
  // Two companies AND unconfirmed days at one of them. Nothing about either
  // feature suppresses the other: they occupy different cells and different
  // colours.
  const row = {
    ...TORIKA_ROWS[0], days: 2, approved_days: 1, unconfirmed_days: 1,
    unconfirmed_lines: [{ date: '2026-09-06', home: '#21 Golden Legacy Elderly Care' }],
  };
  const rows = [row, TORIKA_ROWS[1]];

  it('still names the other company', () => {
    expect(othersFor(rows, row)).toEqual([{ llc: 'LLC-0009', days: 5 }]);
  });

  it('and still flags the unconfirmed day', () => {
    expect(rowConfirmationTone(row)).toBe('unconfirmed');
  });

  it('the two blocks are rendered from different sources and different colours', () => {
    // sky for "who pays", red/amber for "what is behind the days". If they ever
    // share a colour the row stops being readable at a glance.
    expect(PANEL).toContain('text-sky-800 dark:text-sky-300">\n                            Also paid by');
    expect(PANEL).toContain('text-red-700 dark:text-red-400">\n                            {r.unconfirmed_days} day{Number(r.unconfirmed_days)');
    expect(PANEL).toContain('text-amber-700 dark:text-amber-400">');
  });
});
