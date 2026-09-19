// ============================================================================
// The pay rate gets ONE definition, and the preview reads it.
//
// ── THE DEFECT ──────────────────────────────────────────────────────────────
// The two payout functions resolved a worker's rate differently:
//
//   get_outstanding_payouts    COALESCE(<aggregated sra.pay_rate for that
//                              staff+home>, staff.pay_rate)
//   get_period_payout_preview  staff.pay_rate ALONE
//
// Shanice Bryan started 09/09; her $160 was entered on 09/15 on her ROLE
// ASSIGNMENT at #20 Abounding Peace Elderly Care II, which is where the office
// enters a rate. For a week the preview said "missing pay rate" and priced her
// days to nothing while Outstanding priced her at $160. The owner believed the
// rate had been saved, because it had.
//
// ── WHY THIS SUITE EXISTS ALONGSIDE THE SQL ONE ─────────────────────────────
// supabase/tests/payout_rate + scripts/verify-payout-rate-sql.sh prove the
// BEHAVIOUR against a real PostgreSQL server (and CI runs them). They cannot
// run inside `npm test`. What runs here is the part that can: the migration is
// asserted TEXT SURGERY on the live definitions, and a needle transcribed
// wrongly is a migration that refuses at deploy time. This suite READS THE
// MIGRATION'S OWN NEEDLES out of its VALUES blocks, decodes the Postgres
// literals, and applies them to the verbatim live definitions — so every count
// and every length is checked by running the substitution, not by grepping for
// it.
//
// ── WHAT WAS MEASURED, READ-ONLY, AGAINST PRODUCTION (2026-09-19) ───────────
//   get_outstanding_payouts    md5 7db1a6fe58bb3dcb2a03f9072bce7c61,  6659 chars
//   get_period_payout_preview  md5 7568bbd936f24cf2a2de0d6ab687cfc8, 14047 chars
//   After the substitutions: 6,988 and 16,197 chars.
//
//   staff_role_assignment: 131 active rows, 49 (worker, home) pairs carrying a
//   rate, and 10 DUPLICATE ACTIVE PAIRS across 8 people — the reason the rate
//   must be aggregated before it is joined.
//
//   All 49 of those rates currently EQUAL the staff record's rate, so no live
//   preview row moves today: Shanice's staff record has since been given $160
//   too. The defect is latent, not dormant — it bites the next time a rate is
//   entered where the office enters one and nowhere else.
// ============================================================================
import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SQL = fs.readFileSync(
  path.join(ROOT, 'supabase/migrations/20260919063500_payout_rate_resolution_shared_definition.sql'), 'utf8');
// The live definitions, verbatim. Everything below is applied to THESE.
const OUT_EVIDENCE = fs.readFileSync(
  path.join(ROOT, 'supabase/tests/payout_rate/00a_live_get_outstanding_payouts.sql'), 'utf8');
const PRE_EVIDENCE = fs.readFileSync(
  path.join(ROOT, 'supabase/tests/payout_rate/00b_live_get_period_payout_preview.sql'), 'utf8');

// The evidence files carry a prose header, and a GRANT tail that is not part of
// the definition. pg_get_functiondef ends at the closing dollar quote.
const liveDef = (text) => {
  const body = text.slice(text.indexOf('CREATE OR REPLACE FUNCTION'));
  return body.slice(0, body.indexOf('$function$;') + '$function$'.length) + '\n';
};
const LIVE_OUT = liveDef(OUT_EVIDENCE);
const LIVE_PRE = liveDef(PRE_EVIDENCE);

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

// The migration carries two patch blocks, in this order: get_outstanding_payouts
// then get_period_payout_preview. They are split on the section heading rather
// than on the DO tag, because both blocks use $mig$.
const SPLIT = SQL.indexOf('-- 3. get_period_payout_preview');
const OUT_BLOCK = SQL.slice(0, SPLIT);
const PRE_BLOCK = SQL.slice(SPLIT);
const OUT_NEEDLES = parseNeedles(OUT_BLOCK);
const PRE_NEEDLES = parseNeedles(PRE_BLOCK);
const applyAll = (text, needles) =>
  needles.reduce((t, n) => t.split(n.needle).join(n.replacement), text);

// ── THE EVIDENCE ────────────────────────────────────────────────────────────

describe('the text being patched is the live function, not a copy of one', () => {
  it('is the exact get_outstanding_payouts production returned on 2026-09-19', () => {
    expect(md5(LIVE_OUT)).toBe('7db1a6fe58bb3dcb2a03f9072bce7c61');
    expect(LIVE_OUT.length).toBe(6659);
  });

  it('is the exact get_period_payout_preview production returned on 2026-09-19', () => {
    expect(md5(LIVE_PRE)).toBe('7568bbd936f24cf2a2de0d6ab687cfc8');
    expect(LIVE_PRE.length).toBe(14047);
  });

  it('shows the defect: the preview reads the staff record alone', () => {
    // The whole bug, in one line of the live definition.
    expect(LIVE_PRE).toContain('           st.pay_rate as r, st.payment_method as pm');
    expect(LIVE_PRE).not.toContain('staff_role_assignment');
    // ...while Outstanding aggregates the role assignment and falls back.
    expect(LIVE_OUT).toContain('max(sra.pay_rate) AS pay_rate');
    expect(LIVE_OUT).toContain('COALESCE(r.pay_rate, st.pay_rate) AS eff_rate');
  });

  it('shows the fan-out guard the fix must not lose', () => {
    // Aggregated to one row per (staff, home) BEFORE anything joins to it.
    expect(LIVE_OUT).toContain('   GROUP BY sra.staff_id, sra.facility_id');
    expect(LIVE_OUT).toContain(
      'LEFT JOIN rate_at_home r ON r.staff_id = t.staff_id AND r.facility_id = t.facility_id');
  });

  it('carries every earlier migration this change must preserve', () => {
    // 20260905140200 loan caps
    expect(LIVE_PRE).toContain('least(l.installment_amount, l.balance_remaining) amt');
    expect(LIVE_PRE).toContain('and l.balance_remaining > 0');
    expect(LIVE_PRE).toContain('and (l.first_period_start is null or l.first_period_start <= s)');
    // 20260910130000 shared unsettled-day definition, in BOTH functions
    expect(LIVE_PRE).toContain('from public.payout_unsettled_days(s, e) u');
    expect(LIVE_OUT).toContain('public.payout_unsettled_days(p.period_start, p.period_end)');
    // 20260910221710 approved-timecard flag
    expect(LIVE_PRE).toContain('case when v_require then 0 else 1 end from sched');
    expect(LIVE_PRE).toContain("count(*) filter (where b.src = 'timecard') ad,");
    // 20260905120100 supplemental lines
    expect(LIVE_PRE).toContain('supp_src as (');
    expect(LIVE_PRE).toContain('order by 2, 4, 18;');
  });
});

// ── THE SURGERY, ACTUALLY RUN ───────────────────────────────────────────────

describe('the migration patches get_outstanding_payouts, needle by needle', () => {
  it('carries two substitutions and reads the function\'s own definition', () => {
    expect(OUT_NEEDLES).toHaveLength(2);
    expect(SQL).toContain(
      "SELECT pg_get_functiondef('public.get_outstanding_payouts(text,uuid)'::regprocedure) INTO v_def;");
  });

  it('applies every needle exactly once, with exact length arithmetic', () => {
    let cur = LIVE_OUT;
    for (const { label, needle, replacement, expected } of OUT_NEEDLES) {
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
    expect(cur.length).toBe(6988);
  });

  it('removes exactly the five lines it means to, and nothing else', () => {
    const patched = applyAll(LIVE_OUT, OUT_NEEDLES);
    const after = new Set(patched.split('\n'));
    const removed = LIVE_OUT.split('\n').filter((l) => !after.has(l));
    expect(removed).toEqual([
      '  SELECT sra.staff_id, sra.facility_id, max(sra.pay_rate) AS pay_rate',
      '    FROM staff_role_assignment sra',
      "   WHERE sra.status = 'active'",
      '   GROUP BY sra.staff_id, sra.facility_id',
      '         COALESCE(r.pay_rate, st.pay_rate) AS eff_rate',
    ]);
  });

  it('leaves the patched definition reading the helper and nothing else', () => {
    const patched = applyAll(LIVE_OUT, OUT_NEEDLES);
    expect(patched).toContain('FROM public.payout_rate_at_home() r');
    // The table is gone from the definition entirely — comments included, which
    // is what the migration's own survivor assertion requires.
    expect(patched).not.toContain('staff_role_assignment');
    // ...and every other moving part is untouched.
    expect(patched).toContain(
      'LEFT JOIN rate_at_home r ON r.staff_id = t.staff_id AND r.facility_id = t.facility_id');
    expect(patched).toContain('SUM(tc.pay_days * tc.eff_rate)');
    expect(patched).toContain('count(DISTINCT tc.eff_rate)');
    expect(patched).toContain('public.payout_unsettled_days(p.period_start, p.period_end)');
    expect(patched).toContain(
      'ORDER BY b.period_start DESC, public.payout_llc_label(b.llc_id), worker;');
    // The return type is unchanged, which is why no DROP is needed.
    expect(patched).toContain('unsettled_dates date[])');
  });
});

describe('the migration patches get_period_payout_preview, needle by needle', () => {
  it('carries five substitutions and reads the function\'s own definition', () => {
    expect(PRE_NEEDLES).toHaveLength(5);
    expect(SQL).toContain(
      "SELECT pg_get_functiondef('public.get_period_payout_preview(date,date)'::regprocedure) INTO v_def;");
  });

  it('applies every needle exactly once, with exact length arithmetic', () => {
    let cur = LIVE_PRE;
    for (const { label, needle, replacement, expected } of PRE_NEEDLES) {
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
    expect(cur.length).toBe(16197);
  });

  it('removes exactly the seven lines it means to, and nothing else', () => {
    const patched = applyAll(LIVE_PRE, PRE_NEEDLES);
    const after = new Set(patched.split('\n'));
    const removed = LIVE_PRE.split('\n').filter((l) => !after.has(l));
    expect(removed).toEqual([
      '           st.pay_rate as r, st.payment_method as pm',
      '    select b.sid, b.w, b.ak, b.pl, b.pm, b.r,',
      '    from base b group by b.sid, b.w, b.ak, b.pl, b.pm, b.r',
      '  ranked as (select a.*, row_number() over (partition by a.sid order by a.d desc, a.pl) rn from agg a),',
      "  select r.sid, r.w, nullif(r.ak,''), r.pl, r.loc, r.d, r.r, (r.d*r.r)::numeric,",
      '         (r.d*r.r) - coalesce(ln.amt, 0) + coalesce(adj.amt, 0),',
      '         r.pm, (r.r is null), r.src,',
    ]);
  });

  it('reads the shared definition and stops reading the staff record', () => {
    const patched = applyAll(LIVE_PRE, PRE_NEEDLES);
    expect(patched).toContain('left join public.payout_rate_at_home() er');
    expect(patched).toContain('on er.staff_id = a.sid and er.facility_id = a.fid');
    // The bug, gone. Both migrations' survivor assertions require this.
    expect(patched).not.toContain('st.pay_rate');
    expect(patched).not.toContain('staff_role_assignment');
  });

  it('stops grouping by the rate, because the rate is now per home', () => {
    const patched = applyAll(LIVE_PRE, PRE_NEEDLES);
    // Had the rate stayed a GROUP BY key once it varied by home, a worker with
    // two homes under one paying company would have split into TWO preview rows.
    expect(patched).toContain('    from base b group by b.sid, b.w, b.ak, b.pl, b.pm\n');
    expect(patched).not.toContain('group by b.sid, b.w, b.ak, b.pl, b.pm, b.r');
    // The four aggregates that carry it instead.
    for (const agg of ['rate_variants', 'one_rate', 'rateless_rows', 'paid_rate_sum']) {
      expect(patched, agg).toContain(agg);
    }
  });

  it('derives the rate and the gross the way Outstanding does', () => {
    const patched = applyAll(LIVE_PRE, PRE_NEEDLES);
    // One rate → that rate and d * rate, the old expression byte for byte.
    expect(patched).toContain('when a.rate_variants <= 1 then (a.d * a.one_rate)::numeric');
    // Several → the blend, which is round(gross/days, 2) in Outstanding too.
    expect(patched).toContain('when a.d > 0 then round(a.paid_rate_sum / a.d, 2)');
    // No rate on some day → missing, and NO gross. Never money.
    expect(patched).toContain('case when a.rateless_rows > 0 then null::numeric');
    expect(patched).toContain('r.pm, (r.rateless_rows > 0), r.src,');
    // The three output columns read the derived values, and the net follows.
    expect(patched).toContain('r.loc, r.d, r.eff_rate, r.eff_gross,');
    expect(patched).toContain('r.eff_gross - coalesce(ln.amt, 0) + coalesce(adj.amt, 0),');
  });

  it('leaves every other moving part of the preview untouched', () => {
    const patched = applyAll(LIVE_PRE, PRE_NEEDLES);
    // loans, in full
    expect(patched).toContain('least(l.installment_amount, l.balance_remaining) amt');
    expect(patched).toContain('and l.balance_remaining > 0');
    expect(patched).toContain('and (l.first_period_start is null or l.first_period_start <= s)');
    // the day set, the flag and the three day counts
    expect(patched).toContain('case when v_require then 0 else 1 end from sched');
    expect(patched).toContain('count(*) filter (where b.paid = 1) d,');
    expect(patched).toContain("count(*) filter (where b.src = 'timecard') ad,");
    expect(patched).toContain("else 'mixed' end as src");
    expect(patched).toContain('unconf_src as (');
    expect(patched).toContain('unappr_src as (');
    expect(patched).toContain('orphan as (');
    // open days, from the shared definition
    expect(patched).toContain('from public.payout_unsettled_days(s, e) u');
    expect(patched).toContain('where u.open_timecard or u.service_date < v_today');
    // LLC attribution, the supplemental branch and the ordering
    expect(patched).toContain(
      'not exists (select 1 from primary_row p2 where p2.sid = a3.staff_id)');
    expect(patched).toContain('supp_src as (');
    expect(patched).toContain('Unapplied from the ');
    expect(patched).toContain('order by 2, 4, 18;');
    // Six columns added by 20260910221710 — and no more: no DROP is needed.
    expect(patched).toContain('require_approved boolean)');
    expect(LIVE_PRE.match(/^ RETURNS TABLE\(.*$/m)[0])
      .toBe(patched.match(/^ RETURNS TABLE\(.*$/m)[0]);
  });
});

// ── THE SHARED DEFINITION ITSELF ────────────────────────────────────────────

describe('payout_rate_at_home is the one definition, and cannot fan out', () => {
  const helper = code(SQL).slice(
    code(SQL).indexOf('CREATE OR REPLACE FUNCTION public.payout_rate_at_home()'),
    code(SQL).indexOf('COMMENT ON FUNCTION public.payout_rate_at_home()'),
  );

  it('aggregates the role assignment BEFORE anything joins to it', () => {
    // The fan-out guard, in the one place it now lives. 10 duplicate active
    // (worker, home) pairs exist live; a direct join doubles their days.
    expect(helper).toContain('max(sra.pay_rate) AS pay_rate');
    expect(helper).toContain('GROUP BY sra.staff_id, sra.facility_id');
    // The join to the aggregate is the ONLY join to that data, and it is on the
    // full key, so it is one-to-one.
    expect(helper).toContain('LEFT JOIN role_rate rr ON rr.staff_id = st.id AND rr.facility_id = f.id');
  });

  it('only ever reads ACTIVE role assignments', () => {
    expect(helper).toContain("WHERE sra.status = 'active'");
  });

  it('resolves the fallback itself, so no caller keeps a second copy', () => {
    expect(helper).toContain('COALESCE(rr.pay_rate, st.pay_rate) AS pay_rate');
    // Neither patched definition carries a rate COALESCE of its own any more.
    expect(applyAll(LIVE_OUT, OUT_NEEDLES)).not.toContain('COALESCE(r.pay_rate, st.pay_rate)');
    expect(applyAll(LIVE_PRE, PRE_NEEDLES)).not.toContain('st.pay_rate');
  });

  it('is invoker-rights with no search_path override, like payout_unsettled_days', () => {
    // Called from the SECURITY DEFINER get_outstanding_payouts it runs as the
    // definer; called from the invoker-rights preview it runs as the caller —
    // exactly as the inline expressions it replaces did. So the tables are
    // schema-qualified instead.
    expect(helper).toContain('LANGUAGE sql STABLE');
    expect(helper).not.toContain('SECURITY DEFINER');
    expect(helper).not.toContain('search_path');
    expect(helper).toContain('FROM public.staff_role_assignment sra');
    expect(helper).toContain('FROM public.staff st');
    expect(helper).toContain('CROSS JOIN public.facility f');
  });

  it('is callable by everyone the two readers are callable by', () => {
    // The preview is granted to anon; a helper it calls must be too, or the
    // preview fails for a caller it admits.
    expect(SQL).toContain(
      'GRANT EXECUTE ON FUNCTION public.payout_rate_at_home() TO anon, authenticated, service_role;');
    expect(SQL).toContain('REVOKE EXECUTE ON FUNCTION public.payout_rate_at_home() FROM public;');
  });
});

// ── THE GUARDS THAT MAKE THE SURGERY SAFE ───────────────────────────────────

describe('the migration refuses to patch a definition it does not recognise', () => {
  it('refuses a preview missing the loan caps, the shared open days, or the flag', () => {
    expect(SQL).toContain('Refusing to patch — apply that migration first.');
    expect(SQL).toContain('20260910130000 has not been applied. Refusing to patch.');
    expect(SQL).toContain(
      'does not carry the approved-timecard weight (20260910221710)');
  });

  it('refuses an Outstanding missing the shared unsettled-day definition', () => {
    expect(SQL).toContain(
      'get_outstanding_payouts does not read public.payout_unsettled_days');
  });

  it('refuses on a wrong occurrence count, a leftover, or bad arithmetic', () => {
    expect(SQL).toContain('expected % occurrence(s) of the old expression, found %');
    expect(SQL).toContain('left the old expression behind');
    expect(SQL).toContain('changed the definition length unexpectedly');
  });

  it('asserts the survivors BEFORE it executes anything', () => {
    // Both blocks: every survivor check sits above the EXECUTE, so a needle
    // that ate something it should not have cannot reach the database.
    for (const block of [OUT_BLOCK, PRE_BLOCK]) {
      const exec = block.indexOf('EXECUTE v_def;');
      expect(exec).toBeGreaterThan(-1);
      expect(block.lastIndexOf('RAISE EXCEPTION \'the patched definition')).toBeLessThan(exec);
    }
  });

  it('does not touch the protected payout-run engine or the payment RPCs', () => {
    // generate_disbursement_batch resolves a rate too, and resolves it WRONG
    // (no status filter; a non-deterministic pick among duplicate rows). It is
    // on the protected list: reported in the PR body, not edited here.
    for (const fn of ['generate_disbursement_batch', 'record_contractor_payment',
      'payout_run_mark_paid', 'create_extra_days_payout']) {
      expect(code(SQL), fn).not.toContain(fn);
    }
  });

  it('changes no table', () => {
    const sql = code(SQL);
    expect(sql).not.toMatch(/\bALTER TABLE\b/i);
    expect(sql).not.toMatch(/\bCREATE TABLE\b/i);
    expect(sql).not.toMatch(/\bDROP TABLE\b/i);
    expect(sql).not.toMatch(/\bDROP FUNCTION\b/i);
  });
});
