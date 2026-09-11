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
//      person was there. Measured 2026-09-10, current 09/05–09/18 period: 100
//      scheduled day-rows with no timecard at all, worth $17,300 — of which 24
//      have ALREADY PASSED (11 caregivers, 6 companies, $3,980). The rest are
//      future-dated shifts, counted as paid days before they happen.
//
//   2. A timecard that EXISTS but is not approved is in NEITHER branch: not in
//      `tc` (not approved) and not in `sched` (a timecard exists). The day pays
//      ZERO today, silently — and a worker whose WHOLE period is unapproved
//      reports has no preview row at all. Mereoni Rakula on 2026-09-05 is
//      exactly that: the live function returns nothing for her.
//
// ── WHY THE MIGRATION IS SURGERY, AND WHY THAT IS TESTED HERE ───────────────
// get_period_payout_preview has been dropped and recreated three times in three
// days. An earlier draft of this change was a DROP-and-recreate written against
// the definition as it stood on 2026-09-05 — BEFORE 20260905140200 patched the
// loan CTE — and executing it would have silently reverted the over-collection
// cap, the balance_remaining guard and first_period_start.
//
// So these are not string-presence assertions. The suite READS THE MIGRATION'S
// OWN NEEDLES out of its VALUES block, decodes the Postgres literals, and
// applies them to a verbatim copy of the live function
// (supabase/tests/payout_approved_days/00_live_function.sql, md5
// 274d425c13ee375548fac4377c10131b). Every count, every length, and the
// survival of every loan expression is checked by running the substitution,
// not by grepping for it. A needle transcribed wrongly fails here.
//
// ── WHAT WAS MEASURED, READ-ONLY, AGAINST PRODUCTION (2026-09-10) ───────────
//   Live pg_get_functiondef: md5 274d425c13ee375548fac4377c10131b, 8230 chars.
//   Re-derived after 20260910130000 moved open_src onto the shared
//   public.payout_unsettled_days — the only change, 132 bytes, and no needle
//   touches it.
//   All 8 needles found exactly once, with the lengths this file re-derives.
//
//   FLAG OFF, 2026-08-22 – 2026-09-04 — EVERY ROW IDENTICAL:
//     md5 over all 20 pre-existing columns of all 30 rows is
//     d6400c2ef7b8637d5a8f16baf1ad6018 both before and after.
//     net $40,496.15, loans $1,500.00 (with the cap in effect), days 241
//     = 229 approved + 12 unconfirmed.
//
//   ORPHAN BRANCH, window 2026-09-05: the live function returns NOTHING for
//     Mereoni Rakula; the patched one returns her row at 0 days and $0.00 with
//     {date: 2026-09-05, home: "#9 Golden Heritage Senior Care IV",
//      status: "pending"}.
//
// The pure JS helpers that read these rows ARE executed, below.
// ============================================================================
import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  dayConfirmationTotals, rowConfirmationTone, payoutBlockReason,
  hasDayConfirmationIssues, isReportOnlyRow,
} from '@/lib/payoutDayConfirmation';

const ROOT = process.cwd();
const SQL = fs.readFileSync(
  path.join(ROOT, 'supabase/migrations/20260910221710_payout_preview_approved_days_only.sql'), 'utf8');
// The live definitions, verbatim. Everything below is applied to THESE.
const EVIDENCE = fs.readFileSync(
  path.join(ROOT, 'supabase/tests/payout_approved_days/00_live_function.sql'), 'utf8');
const RUNS_EVIDENCE = fs.readFileSync(
  path.join(ROOT, 'supabase/tests/payout_approved_days/01_live_get_payout_runs.sql'), 'utf8');

// The evidence file carries a prose header and a trailing semicolon; the
// function definition itself is what production returned.
const LIVE = EVIDENCE.slice(EVIDENCE.indexOf('CREATE OR REPLACE FUNCTION')).replace(/;\n?$/, '');
const LIVE_RUNS = RUNS_EVIDENCE.slice(RUNS_EVIDENCE.indexOf('CREATE OR REPLACE FUNCTION')).replace(/;\n?$/, '');

const md5 = (t) => crypto.createHash('md5').update(t, 'utf8').digest('hex');
// The prose quotes clauses and names things this change leaves alone, so a
// "must not appear" assertion has to be about the CODE.
const code = (sql) => sql.replace(/^\s*--.*$/gm, '');

// ── Decoding the migration's own needles ────────────────────────────────────

/**
 * Read one Postgres string-literal chain — E'..\n' || '..' || .. — starting at
 * `i`, returning the decoded text and the position just past it. Only the
 * escapes this migration actually uses are handled; anything else would be a
 * literal the generator did not emit.
 */
function readChain(src, i) {
  let out = '';
  for (;;) {
    while (i < src.length && /\s/.test(src[i])) i += 1;
    let esc = false;
    if (src[i] === 'E' && src[i + 1] === "'") { esc = true; i += 1; }
    if (src[i] !== "'") break;
    i += 1;
    for (;;) {
      if (i >= src.length) throw new Error('unterminated literal');
      if (src[i] === "'" && src[i + 1] === "'") { out += "'"; i += 2; continue; }
      if (src[i] === "'") { i += 1; break; }
      if (esc && src[i] === '\\') {
        const c = src[i + 1];
        out += c === 'n' ? '\n' : c === 't' ? '\t' : c;
        i += 2;
        continue;
      }
      out += src[i]; i += 1;
    }
    // Another literal only continues the chain when joined by ||.
    let j = i;
    while (j < src.length && /\s/.test(src[j])) j += 1;
    if (src[j] === '|' && src[j + 1] === '|') { i = j + 2; continue; }
    break;
  }
  return [out, i];
}

/** Every (label, needle, replacement, expected) tuple in one DO block. */
function parseNeedles(sql) {
  const block = sql.slice(
    sql.indexOf('SELECT * FROM (VALUES\n') + 'SELECT * FROM (VALUES\n'.length,
    sql.indexOf('\n    ) AS t(label,'),
  );
  // Fields are comma-separated at the top level. readChain skips leading
  // whitespace and detects the E prefix itself, so each field is handed the
  // position just past the previous comma — pointing AT the quote would lose
  // the E and with it every \n in the needle.
  const afterComma = (chunk, pos) => chunk.indexOf(',', pos) + 1;
  return block.split(/,\n\n/).map((chunk) => {
    const [label, a] = readChain(chunk, chunk.indexOf("('") + 1);
    const [needle, b] = readChain(chunk, afterComma(chunk, a));
    const [replacement, c] = readChain(chunk, afterComma(chunk, b));
    const expected = Number(chunk.slice(afterComma(chunk, c)).match(/(\d+)/)[1]);
    return { label, needle, replacement, expected };
  });
}

// The migration carries two patch blocks: the preview, then get_payout_runs.
const PREVIEW_BLOCK = SQL.slice(0, SQL.indexOf('DO $runs$'));
const RUNS_BLOCK = SQL.slice(SQL.indexOf('DO $runs$'));
const NEEDLES = parseNeedles(PREVIEW_BLOCK);
const RUNS_NEEDLES = parseNeedles(RUNS_BLOCK);
const applyAll = (text, needles) =>
  needles.reduce((t, n) => t.split(n.needle).join(n.replacement), text);

// ── THE EVIDENCE ────────────────────────────────────────────────────────────

describe('the text being patched is the live function, not a copy of one', () => {
  it('is the exact definition production returned on 2026-09-10', () => {
    expect(md5(LIVE)).toBe('274d425c13ee375548fac4377c10131b');
    expect(LIVE.length).toBe(8230);
  });

  it('carries the SHARED open-days definition, not the old inline CTE', () => {
    // 20260910130000 moved open_src onto public.payout_unsettled_days so the
    // preview and get_outstanding_payouts cannot disagree about which days are
    // open. The migration refuses a definition still carrying the inline CTE.
    expect(LIVE).toContain('from public.payout_unsettled_days(s, e) u');
    expect(LIVE).not.toContain("and sa.status <> 'cancelled'");
  });

  it('carries 20260905140200 loan work — the reason this is surgery', () => {
    expect(LIVE).toContain('least(l.installment_amount, l.balance_remaining) amt');
    expect(LIVE).toContain('and l.balance_remaining > 0');
    expect(LIVE).toContain('and (l.first_period_start is null or l.first_period_start <= s)');
  });

  it('carries 20260905120100 supplemental work too', () => {
    expect(LIVE).toContain('supp_src as (');
    expect(LIVE).toContain('order by 2, 4, 18;');
  });
});

// ── THE SURGERY, ACTUALLY RUN ───────────────────────────────────────────────

describe('the migration patches the live definition, needle by needle', () => {
  it('carries eight substitutions and reads them from the catalog', () => {
    expect(NEEDLES).toHaveLength(8);
    // Not a copy from anywhere: the text it patches is the function's own.
    expect(SQL).toContain('v_def    := pg_get_functiondef(v_oid);');
  });

  it('applies every needle exactly once, with exact length arithmetic', () => {
    let cur = LIVE;
    for (const { label, needle, replacement, expected } of NEEDLES) {
      const found = cur.split(needle).length - 1;
      expect(found, `[${label}] occurrences in the live text`).toBe(expected);
      const before = cur.length;
      cur = cur.split(needle).join(replacement);
      expect(cur.length, `[${label}] length arithmetic`).toBe(
        before + expected * (replacement.length - needle.length),
      );
      expect(cur.split(needle).length - 1, `[${label}] old text left behind`).toBe(0);
      expect(cur.split(replacement).length - 1, `[${label}] replacement count`).toBe(expected);
    }
    expect(cur.length).toBe(14047);
  });

  it('removes exactly nine lines, every one of them intentional', () => {
    const patched = applyAll(LIVE, NEEDLES);
    const after = new Set(patched.split('\n'));
    const removed = LIVE.split('\n').filter((l) => !after.has(l));
    expect(removed).toEqual([
      ' RETURNS TABLE(out_staff_id uuid, worker text, aka text, paying_llc text, worked_at text, days bigint, rate numeric, gross numeric, loan_deduction numeric, adjustments numeric, net_payout numeric, payment_method text, rate_missing boolean, day_source text, llc_unassigned boolean, open_days integer, open_dates date[], supplemental boolean, supplemental_note text, adjustment_lines jsonb)',
      "    select sid, fid, wd, 'timecard'::text src from tc",
      "    union all select sid, fid, wd, 'schedule'::text src from sched",
      '           coalesce(st.payout_llc_override, f.llc_id) as pl, f.name as loc, a.wd, a.src,',
      '           count(*) d,',
      "           case when count(*) filter (where b.src='timecard') = count(*) then 'timecard'",
      "                when count(*) filter (where b.src='schedule') = count(*) then 'schedule'",
      "         coalesce(adj.lines, '[]'::jsonb)",
      '         x.lines',
    ]);
  });
});

describe('the loan work survives the surgery — the whole point', () => {
  const patched = applyAll(LIVE, NEEDLES);

  it.each([
    ['the over-collection cap', 'least(l.installment_amount, l.balance_remaining) amt'],
    ['the balance_remaining guard', 'and l.balance_remaining > 0'],
    ['first_period_start', 'and (l.first_period_start is null or l.first_period_start <= s)'],
  ])('%s survives, and its count is unmoved', (_label, expr) => {
    const before = LIVE.split(expr).length - 1;
    const after = patched.split(expr).length - 1;
    expect(before).toBe(1);
    expect(after).toBe(before);
  });

  it('leaves the whole loan CTE byte-identical', () => {
    const cut = (t) => t.slice(t.indexOf('  ln_src as ('), t.indexOf('  ln_att as ('));
    expect(cut(patched)).toBe(cut(LIVE));
    expect(cut(LIVE)).toContain('least(l.installment_amount, l.balance_remaining)');
  });

  it('no needle so much as mentions a loan', () => {
    NEEDLES.forEach(({ label, needle, replacement }) => {
      expect(needle, `${label} needle`).not.toContain('staff_loan');
      expect(needle, `${label} needle`).not.toContain('installment');
      expect(replacement, `${label} replacement`).not.toContain('staff_loan');
      expect(replacement, `${label} replacement`).not.toContain('installment');
    });
  });
});

describe('the supplemental branch and the ORDER BY survive too', () => {
  const patched = applyAll(LIVE, NEEDLES);

  it('keeps the supplemental CTEs and both note wordings', () => {
    ['supp_src as (', 'supp as (', "'Unapplied from the '", "' earlier pay periods, '",
      'pay it as its own transaction',
      'or not exists (select 1 from primary_row p2 where p2.sid = a3.staff_id)',
    ].forEach((needle) => expect(patched).toContain(needle));
  });

  it('leaves the supp_src CTE byte-identical', () => {
    const cut = (t) => t.slice(t.indexOf('  supp_src as ('), t.indexOf('  supp as ('));
    expect(cut(patched)).toBe(cut(LIVE));
  });

  it('keeps the ORDER BY, and the open-days delegation untouched', () => {
    expect(patched).toContain('order by 2, 4, 18;');
    // open_days answers a DIFFERENT question from unconfirmed_days — is a day
    // unsettled — and since 20260910130000 it is answered by ONE shared
    // function that get_outstanding_payouts reads too. This branch reads it and
    // never rewrites it. Compare from open_src up to the end of open_agg's
    // body; what follows differs only because the new counting CTEs are
    // inserted after it.
    const cut = (t) => t.slice(t.indexOf('  open_src as ('),
                               t.indexOf('    group by x.osid, x.opl'));
    expect(cut(patched)).toBe(cut(LIVE));
    expect(cut(LIVE)).toContain('from public.payout_unsettled_days(s, e) u');
    expect(cut(LIVE)).toContain('where u.open_timecard or u.service_date < v_today');
    expect(cut(LIVE)).toContain('count(distinct (x.ofid, x.od))::int as n');
  });

  it('a supplemental line gains zero in all three day counts', () => {
    expect(patched).toMatch(
      /x\.lines,\n\s*0::bigint,\n\s*0,\n\s*'\[\]'::jsonb,\n\s*0,\n\s*'\[\]'::jsonb,\n\s*v_require/,
    );
  });
});

// ── THE RULE ITSELF ─────────────────────────────────────────────────────────

describe('the flag is a WEIGHT on the day row, never a filter on the day set', () => {
  const patched = applyAll(LIVE, NEEDLES);

  it('keeps every schedule row in the union and weights it 0', () => {
    expect(patched).toContain("union all select sid, fid, wd, 'schedule'::text src,\n"
      + '                     case when v_require then 0 else 1 end from sched');
  });

  it('uses the flag in exactly one computation, and it is the weight', () => {
    // Every other mention just RETURNS it. If the flag ever appears in a where,
    // a join or a having, it has become a filter — and then it could change
    // which (worker, LLC) groups exist, move a loan onto another company, and
    // make a worker vanish from the screen.
    const uses = code(patched).split('\n').map((l) => l.trim())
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
    const cut = (t) => t.slice(t.indexOf('  sched as ('), t.indexOf('  alldays as ('));
    expect(cut(patched)).toBe(cut(LIVE));
  });

  it('counts days as the weighted count, which with the flag off IS count(*)', () => {
    expect(patched).toContain('count(*) filter (where b.paid = 1) d,');
  });

  it('counts approved days off the timecard branch, never by subtraction', () => {
    expect(patched).toContain("count(*) filter (where b.src = 'timecard') ad,");
    expect(code(patched)).not.toMatch(/r\.d\s*-\s*coalesce\(uc\.n/);
  });
});

describe('the three counts', () => {
  const patched = applyAll(LIVE, NEEDLES);

  it('defines unconfirmed with the SAME predicate as the paying branch', () => {
    const sched = LIVE.slice(LIVE.indexOf('  sched as ('), LIVE.indexOf('  alldays as ('));
    const pred = 'and not exists (select 1 from timecard t2\n'
      + '                      where t2.staff_id = sa.staff_id and t2.work_date = sa.service_date)';
    expect(sched).toContain(pred);
    expect(patched).toContain(pred.replace(/t2/g, 't4'));
    expect(patched).toContain('join facility f4 on f4.id = sa.facility_id');
    expect(patched).toContain('join staff st4 on st4.id = sa.staff_id');
  });

  it('does NOT dedupe the unconfirmed COUNT — a split shift is paid twice today', () => {
    expect(patched).toContain('select x.usid, x.upl, count(*)::int n from unconf_src x group by x.usid, x.upl');
    expect(patched).toContain('unconf_day as (select distinct x.usid, x.upl, x.ud, x.uhome from unconf_src x)');
  });

  it('defines unapproved as a report that EXISTS and is pending or rejected', () => {
    expect(patched).toContain("and t5.status in ('pending','rejected')");
    const un = patched.slice(patched.indexOf('unappr_src as ('), patched.indexOf('  unappr as ('));
    // 'paid' is a real timecard status. Counting it would report a settled
    // period as blocked forever.
    expect(un).not.toContain("'approved'");
    expect(un).not.toContain("'paid'");
    expect(un).toContain('and coalesce(t5.is_time_off,false) = false');
    expect(un).toContain("and coalesce(t5.pay_code,'regular') = 'regular'");
  });

  it('names the home and the date on every line, not just a count', () => {
    expect(patched).toContain("jsonb_build_object('date', d.ud, 'home', d.uhome)");
    expect(patched).toContain("jsonb_build_object('date', x.nd, 'home', x.nhome, 'status', x.nstat)");
  });

  it('gives a worker with no ranked row a row of their own, worth nothing', () => {
    expect(patched).toContain('and not exists (select 1 from ranked r2 where r2.sid = p.psid and r2.pl = p.ppl)');
    const branch = patched.slice(patched.indexOf('  from orphan o'), patched.indexOf('  from supp x'));
    // It reads none of the money CTEs, so it cannot move a total or an
    // attachment.
    ['ln.', 'adj.', 'primary_row'].forEach((cte) => expect(branch).not.toContain(cte));
  });
});

// ── THE MIGRATION'S OWN GUARD RAILS ─────────────────────────────────────────

describe('the migration refuses rather than guesses', () => {
  it('RAISEs when a needle does not match exactly, and says why', () => {
    expect(SQL).toContain('IF v_n_old <> r.expected THEN');
    expect(SQL).toContain('The live function is not what this migration was written against');
  });

  it('checks the length moved by exactly the substitution arithmetic', () => {
    expect(SQL).toContain('IF length(v_next) <> v_len + r.expected * (length(r.replacement) - length(r.needle)) THEN');
  });

  it('refuses outright on a definition that predates the loan caps', () => {
    expect(SQL).toContain("does not carry the loan deduction caps (20260905140200). Refusing to patch");
  });

  it('asserts the loan expressions survive BEFORE it executes anything', () => {
    const patchAt = SQL.indexOf('DROP FUNCTION public.get_period_payout_preview(date, date);');
    expect(SQL.indexOf("the loan cap changed count during the patch")).toBeLessThan(patchAt);
    expect(SQL.indexOf("least(l.installment_amount, l.balance_remaining) amt'")).toBeLessThan(patchAt);
  });

  it('re-checks the RECREATED function and RAISEs if the loan work is gone', () => {
    ['REVERTED the loan over-collection cap', 'REVERTED the balance_remaining > 0 guard',
      'REVERTED the first_period_start guard', 'lost the supplemental branch',
      'lost the ORDER BY',
    ].forEach((msg) => expect(SQL).toContain(msg));
  });

  it('captures the ACL before the DROP and replays it after', () => {
    const capture = SQL.indexOf('INTO v_acl');
    const drop = SQL.indexOf('DROP FUNCTION public.get_period_payout_preview(date, date);');
    const replay = SQL.indexOf('EXECUTE v_acl;');
    expect(capture).toBeGreaterThan(-1);
    expect(capture).toBeLessThan(drop);
    expect(replay).toBeGreaterThan(drop);
    // And proves it came back.
    expect(SQL).toContain('the ACL was not replayed');
  });

  it('is re-runnable', () => {
    expect(SQL).toContain("IF v_def LIKE '%v_require%' THEN");
    expect(SQL).toContain("already counts approved days only — left alone");
  });

  it('seeds the flag OFF, and reads OFF when it cannot read it at all', () => {
    expect(SQL).toContain("VALUES ('payout_require_approved_timecard', 'off')");
    expect(SQL).toContain('ON CONFLICT (key) DO NOTHING');
    expect(SQL).toContain("in (''on'',''true'',''enforce'',''1'',''yes'')");
    expect(SQL).toContain("    false);");
  });

  it('reloads PostgREST so the new columns are visible', () => {
    expect(SQL).toContain("NOTIFY pgrst, 'reload schema'");
  });
});

describe('the output contract', () => {
  const patched = applyAll(LIVE, NEEDLES);
  const RETURNS = patched.slice(patched.indexOf(' RETURNS TABLE('), patched.indexOf('\n LANGUAGE'));

  it('keeps every existing column, in order, with its type', () => {
    // get_payout_runs and the payroll screens read these. Renaming, removing or
    // reordering one silently moves a money column.
    const existing = 'out_staff_id uuid, worker text, aka text, paying_llc text, worked_at text, '
      + 'days bigint, rate numeric, gross numeric, loan_deduction numeric, adjustments numeric, '
      + 'net_payout numeric, payment_method text, rate_missing boolean, day_source text, '
      + 'llc_unassigned boolean, open_days integer, open_dates date[], supplemental boolean, '
      + 'supplemental_note text, adjustment_lines jsonb';
    expect(RETURNS).toContain(`RETURNS TABLE(${existing},`);
  });

  it('APPENDS the six new columns, after all of them', () => {
    expect(RETURNS).toContain('adjustment_lines jsonb, approved_days bigint, '
      + 'unconfirmed_days integer, unconfirmed_lines jsonb, unapproved_days integer, '
      + 'unapproved_lines jsonb, require_approved boolean)');
  });
});

// ── get_payout_runs COUNTED THE WRONG THING ─────────────────────────────────
//
// A live defect, independent of the flag: pv_agg sums days by day_source, which
// is ONE LABEL FOR A WHOLE ROW, so every day of a partly-unconfirmed worker is
// counted. Measured 2026-09-07 for 2026-08-22–2026-09-04: 56 shown, 12 true,
// over-stating by 44 already-signed days across five companies —
// LLC-0003 14/1, LLC-0005 14/1, LLC-0010 14/4, LLC-0009 10/4, LLC-0012 4/2.

describe('get_payout_runs is patched off the same live text', () => {
  it('is the exact definition production returned, still unchanged on 2026-09-10', () => {
    // Unlike the preview, get_payout_runs has not moved since this was written,
    // so this half of the migration applies exactly as it was.
    expect(md5(LIVE_RUNS)).toBe('1a0a6ef58e6a29862bf566df1791b80a');
    expect(LIVE_RUNS.length).toBe(2891);
  });

  it('carries the defect this fixes', () => {
    expect(LIVE_RUNS).toContain(
      "sum(case when pv.day_source='timecard' then 0 else coalesce(pv.days,0) end) unconfirmed");
  });

  it('applies all three needles exactly once, with exact length arithmetic', () => {
    expect(RUNS_NEEDLES).toHaveLength(3);
    let cur = LIVE_RUNS;
    for (const { label, needle, replacement, expected } of RUNS_NEEDLES) {
      const found = cur.split(needle).length - 1;
      expect(found, `[${label}] occurrences in the live text`).toBe(expected);
      const before = cur.length;
      cur = cur.split(needle).join(replacement);
      expect(cur.length, `[${label}] length arithmetic`).toBe(
        before + expected * (replacement.length - needle.length));
      expect(cur.split(needle).length - 1, `[${label}] old text left behind`).toBe(0);
    }
  });
});

describe('both screens now read ONE source for the day counts', () => {
  const patchedRuns = applyAll(LIVE_RUNS, RUNS_NEEDLES);

  it('sums the preview per-row counts instead of re-deriving them', () => {
    expect(patchedRuns).toContain('sum(coalesce(pv.unconfirmed_days,0)) unconfirmed');
    expect(patchedRuns).toContain('sum(coalesce(pv.unapproved_days,0)) unapproved');
  });

  it('cannot re-derive from day_source, because it no longer selects it', () => {
    // The root cause was that a row-level label was summed as if it described
    // each day. Removing it from `pv` is what stops the next person reaching
    // for it again.
    expect(code(patchedRuns)).not.toContain('pv.day_source');
    expect(code(patchedRuns)).not.toContain('pv.days');
    expect(code(patchedRuns)).not.toContain("sum(case when pv.day_source");
  });

  it('drops pending_tc, which disagreed with the preview on two counts', () => {
    // It counted only 'pending', never 'rejected', and ignored pay_code.
    expect(LIVE_RUNS).toContain('pending_tc');
    expect(code(patchedRuns)).not.toContain('pending_tc');
    expect(code(patchedRuns)).not.toContain('ptc.');
    expect(patchedRuns).toContain('coalesce(pv_agg.unapproved,0), coalesce(pv_agg.unassigned,0)');
  });

  it('reads the SAME columns the run screen and preview panel read', () => {
    // dayConfirmationTotals sums these two per row; so does pv_agg now. One
    // source, so the run list, the run detail and the preview cannot disagree.
    ['unconfirmed_days', 'unapproved_days'].forEach((col) => {
      expect(patchedRuns).toContain(`pv.${col}`);
      expect(applyAll(LIVE, NEEDLES)).toContain(`${col} `);
    });
  });

  it('keeps everything else about the run list', () => {
    ['full outer join runs on runs.llc_id = pv_agg.llc',
      'where coalesce(pv_agg.llc, runs.llc_id) is not null order by 2;',
      'coalesce(pv_agg.workers,0), coalesce(pv_agg.net,0), coalesce(pv_agg.unconfirmed,0),',
      "count(*) filter (where coalesce(e.payment_status,'pending')<>'pending') paid_n",
    ].forEach((needle) => expect(patchedRuns).toContain(needle));
  });

  it('needs no DROP — the return type does not change', () => {
    const before = LIVE_RUNS.slice(LIVE_RUNS.indexOf(' RETURNS TABLE('), LIVE_RUNS.indexOf('\n LANGUAGE'));
    const after = patchedRuns.slice(patchedRuns.indexOf(' RETURNS TABLE('), patchedRuns.indexOf('\n LANGUAGE'));
    expect(after).toBe(before);
    expect(RUNS_BLOCK).not.toContain('DROP FUNCTION');
    expect(RUNS_BLOCK).toContain('EXECUTE v_def;');
  });

  it('refuses to run before the preview exposes the columns', () => {
    expect(RUNS_BLOCK).toContain(
      'get_period_payout_preview does not expose unconfirmed_days yet — the block above must run first');
    // And is ordered after it in the file.
    expect(SQL.indexOf('DO $patch$')).toBeLessThan(SQL.indexOf('DO $runs$'));
  });

  it('is re-runnable, and RAISEs rather than guesses', () => {
    expect(RUNS_BLOCK).toContain("IF v_def LIKE '%pv.unconfirmed_days%' THEN");
    expect(RUNS_BLOCK).toContain('The live function is not what this migration was written against');
    expect(RUNS_BLOCK).toContain('the day_source-based unconfirmed sum is still there');
  });
});

// ── THE 2026-09-11 03:30 UTC DEPLOY FAILURE ─────────────────────────────────
// The migration merged and the production deploy rolled back on the migration's
// OWN guard: ERROR: the day_source-based unconfirmed sum is still there
// (SQLSTATE P0001). The patch had not failed. All three needles applied and the
// function came out byte-for-byte as this file derives it — but the
// replacement DELIBERATELY QUOTES the old expression in a comment, to say what
// was wrong with it, and the guard searched the whole definition.
//
// A must-be-ABSENT assertion has to read the CODE. A must-be-PRESENT one may
// read either: a comment cannot make one of those pass when the code is gone,
// only the reverse. These tests execute the substitution and then evaluate both
// guards the way the migration now evaluates them.

describe('a must-be-ABSENT guard reads the code, not the comments', () => {
  const patchedRuns = applyAll(LIVE_RUNS, RUNS_NEEDLES);

  it('reproduces the false positive that rolled the deploy back', () => {
    // What the deployed guard matched, verbatim — a comment, not an expression.
    expect(patchedRuns).toContain(
      "  --     sum(case when pv.day_source='timecard' then 0 else coalesce(pv.days,0) end)");
    expect(patchedRuns).toContain(
      '  -- (pending_tc and this join are gone: the unapproved count is pv_agg');
    // Whole-definition searches — what the migration used to do — still hit.
    expect(patchedRuns.includes('sum(case when pv.day_source')).toBe(true);
    expect(patchedRuns.includes('pending_tc')).toBe(true);
  });

  it('is clean once the comment lines are stripped', () => {
    expect(code(patchedRuns).includes('sum(case when pv.day_source')).toBe(false);
    expect(code(patchedRuns).includes('pending_tc')).toBe(false);
  });

  it('still fires when the old code really is there — not vacuous', () => {
    expect(code(LIVE_RUNS).includes('sum(case when pv.day_source')).toBe(true);
    expect(code(LIVE_RUNS).includes('pending_tc')).toBe(true);
  });

  it('is how the migration now asserts it', () => {
    // Both guards read a comment-stripped copy, built the same way.
    expect(RUNS_BLOCK).toContain("WHERE ltrim(ln) NOT LIKE '--%'");
    expect(RUNS_BLOCK).toContain("position('sum(case when pv.day_source' in v_code) <> 0");
    expect(RUNS_BLOCK).not.toContain("position('sum(case when pv.day_source' in v_def)");
    const verify = SQL.slice(SQL.indexOf('DO $runs_verify$'), SQL.indexOf('$runs_verify$;'));
    expect(verify).toContain("WHERE ltrim(ln) NOT LIKE '--%'");
    expect(verify).toContain("IF d_code LIKE '%pending_tc%' THEN");
    expect(verify).not.toContain("IF d LIKE '%pending_tc%' THEN");
  });

  it('leaves every other guard reading the whole definition, as it should', () => {
    // The two early-exit guards evaluate the LIVE text before any replacement
    // text exists, so no comment of ours can reach them.
    expect(SQL).toContain("IF v_def LIKE '%v_require%' THEN");
    expect(SQL).toContain("IF v_def LIKE '%pv.unconfirmed_days%' THEN");
    expect(code(LIVE).includes('v_require')).toBe(false);
    expect(code(LIVE_RUNS).includes('pv.unconfirmed_days')).toBe(false);
    // And there are exactly two must-be-ABSENT guards in the whole migration.
    const absent = SQL.match(/IF (?:position\([^\n]*\) <> 0|(?:v_code|d_code) LIKE)/g) || [];
    expect(absent).toHaveLength(2);
  });
});

describe('nothing outside the brief is touched', () => {
  it('names no billing, timesheet-link, dispatch or issuer object', () => {
    ['accounting_invoice', 'accounting_payment', 'billing_profile', 'recurringBillingRun',
      'timesheet_link', 'dispatch_queue', 'contractor_payment', 'check_register',
    ].forEach((needle) => expect(code(SQL), `${needle} is out of scope`).not.toContain(needle));
  });

  it('patches exactly two functions, drops one, and writes one row', () => {
    // Only the preview needs a DROP (its return type changes). get_payout_runs
    // is CREATE OR REPLACE in place, so it keeps its ACL.
    expect(SQL.match(/DROP FUNCTION/g)).toHaveLength(1);
    expect(SQL).toContain('DROP FUNCTION public.get_period_payout_preview(date, date);');
    // The SET of functions this migration so much as looks up. Anything else
    // appearing here would be scope creep into somebody else's payroll code.
    const named = [...new Set(
      [...SQL.matchAll(/p\.proname = '(\w+)'/g)].map((m) => m[1]),
    )].sort();
    expect(named).toEqual(['get_payout_runs', 'get_period_payout_preview']);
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
