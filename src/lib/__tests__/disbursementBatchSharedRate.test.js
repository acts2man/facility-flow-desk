// ============================================================================
// The payout-run ENGINE reads the shared rate and basis definitions.
//
// ⚠️ generate_disbursement_batch IS ON THE PROTECTED LIST. It is the live
// payout-run engine: when p_dry_run is false it inserts disbursement_batch and
// disbursement_entry rows, flips timecards to 'paid' when p_mark_paid, and marks
// staff_payroll_adjustment rows applied. It is edited here deliberately and at
// the owner's explicit instruction — see the migration header.
//
// ── THE FOUR DEFECTS ────────────────────────────────────────────────────────
//   1. The daily branch had NO `sra.status = 'active'` filter, so a TERMINATED
//      role assignment's rate could price a payout run.
//   2. It resolved that rate with a `SELECT … INTO` carrying no aggregation and
//      no ORDER BY, so with duplicate active rows (10 pairs live, 8 people) the
//      winner was whichever the plan returned first — not max(), which is what
//      both payout screens use. The engine could disagree with the screens that
//      authorise the run. The SQL proof suite demonstrates it doing exactly
//      that: it paid $160 where the shared definition says $180.
//   3. pay_rate_type came off that same unfiltered row and gates the worker:
//      `if coalesce(v_type,'daily') <> 'daily' then continue`. A stale 'monthly'
//      on an inactive row drops the person out of the run — no line, no warning,
//      no money.
//   4. The monthly branch joined staff_role_assignment directly on is_primary,
//      so one loop iteration per matching row meant two active primary rows paid
//      a worker TWICE.
//
// ── WHY THIS SUITE EXISTS ALONGSIDE THE SQL ONE ─────────────────────────────
// supabase/tests/disbursement_rate + scripts/verify-disbursement-rate-sql.sh
// prove the behaviour against a real PostgreSQL server — including a REAL run
// with p_dry_run = false — and CI runs them. They cannot run inside `npm test`.
// What runs here is the part that can: this suite READS THE MIGRATION'S OWN
// NEEDLES out of its VALUES block, decodes the Postgres literals, and applies
// them to the verbatim live definition, so every count and every length is
// checked by running the substitution rather than by grepping for it.
//
// ── WHAT WAS MEASURED, READ-ONLY, AGAINST PRODUCTION (2026-09-19) ───────────
//   generate_disbursement_batch  md5 e4c4e5ede908840da361a8af8621ce0c, 11597 chars
//   After the two substitutions: 13,576 chars.
//
//   A DRY RUN of the live period 09/05–09/18 (every write in the function is
//   behind `if not p_dry_run`, all six sites confirmed, so this is a pure read;
//   verified afterwards that no batch, entry or applied adjustment appeared):
//     56 entries, all daily, 0 monthly, 0 workers with two lines
//     gross $84,390.00  adjustments -$73.87  net $84,316.13
//     fingerprint 568d82ad1679b6b3649ba3b099d5a8e1
//
//   NOT ONE live worker prices differently under the new rules — 0 of 56 pairs
//   this period, and 0 of 143 pairs across every approved/paid day on record.
//   Every inactive role row's pay_rate equals that worker's staff.pay_rate,
//   pay_rate_type is only ever 'daily' or NULL live, no worker has two active
//   is_primary rows, and the monthly branch is currently dead. All four defects
//   are LATENT.
// ============================================================================
import { describe, it, expect } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const SQL = fs.readFileSync(
  path.join(ROOT, 'supabase/migrations/20261001202130_disbursement_batch_shared_rate.sql'), 'utf8');
const EVIDENCE = fs.readFileSync(
  path.join(ROOT, 'supabase/tests/disbursement_rate/00_live_generate_disbursement_batch.sql'), 'utf8');

// The evidence file carries a prose header, and a GRANT tail that is not part of
// the definition. pg_get_functiondef ends at the closing dollar quote.
const body = EVIDENCE.slice(EVIDENCE.indexOf('CREATE OR REPLACE FUNCTION'));
const LIVE = body.slice(0, body.indexOf('$function$;') + '$function$'.length) + '\n';

const md5 = (t) => crypto.createHash('md5').update(t, 'utf8').digest('hex');
const code = (sql) => sql.replace(/^\s*--.*$/gm, '');

// ── Decoding the migration's own needles ────────────────────────────────────
// Same reader the #846 suite uses: the migration is the source of truth for what
// it substitutes, and a needle transcribed wrongly must fail here.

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
    let j = i;
    while (j < src.length && /\s/.test(src[j])) j += 1;
    if (src[j] === '|' && src[j + 1] === '|') { i = j + 2; continue; }
    break;
  }
  return [out, i];
}

function parseNeedles(sql) {
  const block = sql.slice(
    sql.indexOf('SELECT * FROM (VALUES\n') + 'SELECT * FROM (VALUES\n'.length,
    sql.indexOf('\n    ) AS t(label,'),
  );
  const afterComma = (chunk, pos) => chunk.indexOf(',', pos) + 1;
  return block.split(/,\n\n/).map((chunk) => {
    const [label, a] = readChain(chunk, chunk.indexOf("('") + 1);
    const [needle, b] = readChain(chunk, afterComma(chunk, a));
    const [replacement, c] = readChain(chunk, afterComma(chunk, b));
    const expected = Number(chunk.slice(afterComma(chunk, c)).match(/(\d+)/)[1]);
    return { label, needle, replacement, expected };
  });
}

const NEEDLES = parseNeedles(SQL);
const applyAll = (text, needles) =>
  needles.reduce((t, n) => t.split(n.needle).join(n.replacement), text);
const PATCHED = applyAll(LIVE, NEEDLES);
const count = (hay, needle) => hay.split(needle).length - 1;

// ── THE EVIDENCE ────────────────────────────────────────────────────────────

describe('the text being patched is the live payout engine, not a copy of one', () => {
  it('is the exact definition production returned on 2026-09-19', () => {
    expect(md5(LIVE)).toBe('e4c4e5ede908840da361a8af8621ce0c');
    expect(LIVE.length).toBe(11597);
  });

  it('shows all four defects in the live text', () => {
    // 1. no status filter on the daily branch
    expect(LIVE).toContain(
      'left join staff_role_assignment sra on sra.staff_id=s.id and sra.facility_id=rec.facility_id');
    expect(LIVE).not.toContain(
      "left join staff_role_assignment sra on sra.staff_id=s.id and sra.facility_id=rec.facility_id and sra.status='active'");
    // 2. a SELECT … INTO with no aggregation and no ORDER BY
    expect(LIVE).toContain('coalesce(sra.pay_rate, s.pay_rate)');
    expect(LIVE).not.toContain('max(sra.pay_rate)');
    // 3. the basis off that same row, gating the worker
    expect(LIVE).toContain('coalesce(sra.pay_rate_type, s.pay_rate_type)');
    expect(LIVE).toContain("if coalesce(v_type,'daily') <> 'daily' then continue; end if;");
    // 4. the monthly branch joins the table directly
    expect(LIVE).toContain(
      "join staff_role_assignment sra on sra.staff_id=s.id and sra.is_primary and sra.status='active'");
  });

  it('is invoker-rights plpgsql returning jsonb, so no DROP is needed', () => {
    expect(LIVE).toContain(' RETURNS jsonb');
    expect(LIVE).toContain(' LANGUAGE plpgsql');
    expect(LIVE).not.toContain('SECURITY DEFINER');
  });

  it('has exactly six dry-run guards, which is what makes a dry run a pure read', () => {
    // The claim the production fingerprint rests on: every write is guarded.
    expect(count(LIVE, 'if not p_dry_run then')).toBe(6);
    expect(count(LIVE, 'insert into disbursement_batch')).toBe(1);
    expect(count(LIVE, 'insert into disbursement_entry')).toBe(3);
    expect(count(LIVE, "update timecard set status='paid'")).toBe(1);
    expect(count(LIVE, 'update staff_payroll_adjustment')).toBe(1);
    expect(count(LIVE, 'update disbursement_batch')).toBe(1);
    expect(count(LIVE, 'update disbursement_entry')).toBe(1);
    // 1 + 3 + 1 + 1 + 1 + 1 = 8 write statements behind 6 guards (the paid-marking
    // sits inside the daily insert's guard, and the two adjustment updates share one).
  });
});

// ── THE SURGERY, ACTUALLY RUN ───────────────────────────────────────────────

describe('the migration patches the live engine, needle by needle', () => {
  it('carries two substitutions and reads the function\'s own definition', () => {
    expect(NEEDLES).toHaveLength(2);
    expect(SQL).toContain(
      "SELECT pg_get_functiondef('public.generate_disbursement_batch(date,date,text,boolean,boolean)'::regprocedure)");
  });

  it('applies every needle exactly once, with exact length arithmetic', () => {
    let cur = LIVE;
    for (const { label, needle, replacement, expected } of NEEDLES) {
      const found = count(cur, needle);
      expect(found, `[${label}] occurrences in the live text`).toBe(expected);
      const before = cur.length;
      cur = cur.split(needle).join(replacement);
      expect(cur.length, `[${label}] length arithmetic`).toBe(
        before + expected * (replacement.length - needle.length),
      );
      expect(count(cur, needle), `[${label}] old text left behind`).toBe(0);
      expect(count(cur, replacement), `[${label}] replacement count`).toBe(expected);
    }
    expect(cur.length).toBe(13576);
  });

  it('removes exactly the thirteen lines it means to, and nothing else', () => {
    const after = new Set(PATCHED.split('\n'));
    const removed = LIVE.split('\n').filter((l) => !after.has(l));
    expect(removed).toEqual([
      '    select t.staff_id, t.facility_id, sum(coalesce(t.pay_days, 1.0))::numeric as days',
      '    from timecard t',
      "    where t.status='approved' and t.is_time_off=false and coalesce(t.pay_code,'regular')='regular'",
      '      and t.work_date between p_period_start and p_period_end',
      '    group by t.staff_id, t.facility_id',
      '    select coalesce(sra.pay_rate, s.pay_rate), coalesce(sra.pay_rate_type, s.pay_rate_type),',
      '           s.first_name||\' \'||s.last_name',
      '      into v_rate, v_type, v_name',
      '    left join staff_role_assignment sra on sra.staff_id=s.id and sra.facility_id=rec.facility_id',
      '    where s.id = rec.staff_id;',
      '           sra.facility_id, coalesce(sra.pay_rate, s.pay_rate) as rate',
      "    join staff_role_assignment sra on sra.staff_id=s.id and sra.is_primary and sra.status='active'",
      "    where s.status='active' and coalesce(sra.pay_rate_type, s.pay_rate_type) = 'monthly'",
    ]);
  });
});

// ── EACH DEFECT, CLOSED ─────────────────────────────────────────────────────

describe('defect 1 — the daily branch no longer reads an inactive role row', () => {
  it('has no unfiltered role-assignment join left', () => {
    expect(PATCHED).not.toContain(
      'left join staff_role_assignment sra on sra.staff_id=s.id and sra.facility_id=rec.facility_id');
  });

  it('gets the rate from the shared definition, which filters on active itself', () => {
    expect(PATCHED).toContain('left join public.payout_rate_at_home() r');
    expect(PATCHED).toContain('on r.staff_id = w.staff_id and r.facility_id = w.facility_id');
  });
});

describe('defect 2 — the rate is no longer a non-deterministic pick', () => {
  it('resolves no rate of its own anywhere', () => {
    expect(PATCHED).not.toContain('coalesce(sra.pay_rate, s.pay_rate)');
  });

  it('reads payout_rate_at_home in BOTH passes', () => {
    // Pass 1 (daily) and pass 2 (monthly). If either kept its own arithmetic the
    // engine could still disagree with the screens for that basis.
    expect(count(PATCHED, 'public.payout_rate_at_home()')).toBe(2);
  });

  it('hoists the resolution out of the loop', () => {
    // It used to be a per-iteration lookup. A set-returning helper called once per
    // iteration would be work squared, so the days are aggregated first.
    expect(PATCHED).toContain('with worked as (');
    expect(PATCHED).toContain('from worked w');
    expect(PATCHED).toContain('v_rate := rec.eff_rate; v_type := rec.eff_type; v_name := rec.eff_name;');
  });
});

describe('defect 3 — the pay basis no longer drops a worker out of the run', () => {
  it('resolves no basis of its own anywhere', () => {
    expect(PATCHED).not.toContain('coalesce(sra.pay_rate_type, s.pay_rate_type)');
  });

  it('reads payout_rate_type_at_home in BOTH passes', () => {
    expect(count(PATCHED, 'public.payout_rate_type_at_home()')).toBe(2);
  });

  it('keeps the daily-basis gate itself — the gate was never the bug', () => {
    // What was wrong was the value fed into it, not the gate.
    expect(PATCHED).toContain("if coalesce(v_type,'daily') <> 'daily' then continue; end if;");
  });

  it('defines the basis with the same shape as the rate, coupled to it', () => {
    const helper = code(SQL).slice(
      code(SQL).indexOf('CREATE OR REPLACE FUNCTION public.payout_rate_type_at_home()'),
      code(SQL).indexOf('COMMENT ON FUNCTION public.payout_rate_type_at_home()'),
    );
    // Aggregated before joining, active rows only, one row per (worker, home).
    expect(helper).toContain('GROUP BY sra.staff_id, sra.facility_id');
    expect(helper).toContain("WHERE sra.status = 'active'");
    expect(helper).toContain('LEFT JOIN role_type rt ON rt.staff_id = st.id AND rt.facility_id = f.id');
    // Coupled to the rate: the winning row is the one max(pay_rate) picks.
    expect(helper).toContain('ORDER BY sra.pay_rate DESC NULLS LAST, sra.id');
    // Falls back to the staff record, and resolves the fallback itself.
    expect(helper).toContain('COALESCE(rt.pay_rate_type, st.pay_rate_type)');
    // Same contract as payout_rate_at_home and payout_unsettled_days.
    expect(helper).toContain('LANGUAGE sql STABLE');
    expect(helper).not.toContain('SECURITY DEFINER');
    expect(helper).not.toContain('search_path');
    expect(helper).toContain('FROM public.staff_role_assignment sra');
  });

  it('grants the basis helper to everyone the engine is callable by', () => {
    expect(SQL).toContain(
      'GRANT EXECUTE ON FUNCTION public.payout_rate_type_at_home() TO anon, authenticated, service_role;');
    expect(SQL).toContain('REVOKE EXECUTE ON FUNCTION public.payout_rate_type_at_home() FROM public;');
  });
});

describe('defect 4 — the monthly branch cannot pay a worker twice', () => {
  it('no longer joins the primary role rows directly', () => {
    expect(PATCHED).not.toContain(
      "join staff_role_assignment sra on sra.staff_id=s.id and sra.is_primary and sra.status='active'");
  });

  it('aggregates them to one row per worker before joining', () => {
    // One loop iteration is one disbursement_entry, so one row per worker is the
    // whole fix.
    expect(PATCHED).toContain('with primary_home as (');
    expect(PATCHED).toContain('       group by sra.staff_id\n');
    expect(PATCHED).toContain('join primary_home ph on ph.staff_id = s.id');
    // Deterministic: the highest-paid primary home, ties broken by facility_id.
    expect(PATCHED).toContain('order by sra.pay_rate desc nulls last, sra.facility_id))[1] as facility_id');
  });

  it('selects monthly workers by the shared basis, not by its own coalesce', () => {
    expect(PATCHED).toContain("where s.status='active' and ty.pay_rate_type = 'monthly'");
  });
});

describe('the ordering is now deterministic', () => {
  it('gives both driving queries an explicit ORDER BY', () => {
    // Neither had one, so the order entries were numbered in — and therefore which
    // line an adjustment attaches to when a worker has two lines of equal gross at
    // one LLC — was whatever the plan produced. This removes nondeterminism; it is
    // the only change here that is not one of the four defects.
    expect(PATCHED).toContain('    order by w.staff_id, w.facility_id\n');
    expect(PATCHED).toContain('    order by s.id\n');
    expect(count(LIVE, '    order by w.staff_id, w.facility_id')).toBe(0);
  });
});

// ── WHAT MUST NOT HAVE MOVED ────────────────────────────────────────────────

describe('every write path and every output the engine already had survives', () => {
  it('keeps all six dry-run guards and all eight write statements', () => {
    expect(count(PATCHED, 'if not p_dry_run then')).toBe(6);
    expect(count(PATCHED, 'insert into disbursement_batch')).toBe(1);
    expect(count(PATCHED, 'insert into disbursement_entry')).toBe(3);
    expect(count(PATCHED, "update timecard set status='paid'")).toBe(1);
    expect(count(PATCHED, 'update staff_payroll_adjustment')).toBe(1);
    expect(count(PATCHED, 'update disbursement_batch')).toBe(1);
    expect(count(PATCHED, 'update disbursement_entry')).toBe(1);
    expect(PATCHED).toContain('if p_mark_paid then');
    expect(PATCHED).toContain('set applied = true, applied_at = now(), applied_batch_id = v_batch_id');
  });

  it('keeps the money arithmetic byte for byte', () => {
    expect(PATCHED).toContain('v_gross := round(coalesce(v_rate,0) * rec.days, 2);');
    expect(PATCHED).toContain('v_gross := round(coalesce(rec.rate,0) * v_factor, 2);');
    expect(PATCHED).toContain("when 'semimonthly' then 0.5 when 'biweekly' then 12.0/26.0");
  });

  it('keeps pass 3 and the adjustment attachment loop', () => {
    expect(PATCHED).toContain('PASS 3: ADJUSTMENT-ONLY LINES');
    expect(PATCHED).toContain('having sum(a.amount) > 0');
    expect(PATCHED).toContain("'adjustment_only'");
    expect(PATCHED).toContain('select distinct on (r.staff_id, r.llc)');
    // Pass 3's display-home preference is the ONE remaining unaggregated read of
    // staff_role_assignment. It resolves no rate and picks no money, so it stays.
    expect(PATCHED).toContain('(exists (select 1 from staff_role_assignment sra');
  });

  it('keeps every field of the returned jsonb', () => {
    for (const frag of [
      "'ok',true,'dry_run',p_dry_run,'batch_id',v_batch_id", "'entry_count',v_count",
      "'adjustment_only_entries',v_adj_only", "'total_gross',round(v_total,2)",
      "'total_adjustments',round(v_adj_total,2)", "'total_net',round(v_total + v_adj_total,2)",
      "'adjustments_applied',v_applied", "'negative_net_entries'", "'unpayable_deductions'",
      "'entries',v_entries",
    ]) {
      expect(PATCHED, frag).toContain(frag);
    }
  });

  it('keeps every disbursement_entry column and the paying-LLC helper', () => {
    expect(count(PATCHED,
      'insert into disbursement_entry (batch_id, staff_id, facility_id, llc_id, staff_name, pay_basis, rate, days_worked, gross_disbursement, adjustments_total, net_disbursement)')).toBe(3);
    expect(count(PATCHED, 'public.payout_paying_llc(rec.staff_id, rec.facility_id)')).toBe(2);
  });

  it('does not change the signature or the return type, so no DROP is needed', () => {
    expect(PATCHED.match(/^CREATE OR REPLACE FUNCTION.*$/m)[0])
      .toBe(LIVE.match(/^CREATE OR REPLACE FUNCTION.*$/m)[0]);
    expect(PATCHED).toContain(' RETURNS jsonb');
    expect(code(SQL)).not.toMatch(/\bDROP FUNCTION\b/i);
  });
});

// ── THE GUARDS THAT MAKE THE SURGERY SAFE ───────────────────────────────────

describe('the migration refuses to patch anything it does not recognise', () => {
  it('refuses without the shared rate definition from #846', () => {
    expect(SQL).toContain('public.payout_rate_at_home() does not exist');
    expect(SQL).toContain('20260919063500');
  });

  it('refuses an engine missing pass 3 or the paying-LLC helper', () => {
    expect(SQL).toContain('does not carry pass 3 (adjustment-only lines)');
    expect(SQL).toContain('does not read public.payout_paying_llc');
  });

  it('refuses on a wrong occurrence count, a leftover, or bad arithmetic', () => {
    expect(SQL).toContain('expected % occurrence(s) of the old expression, found %');
    expect(SQL).toContain('left the old expression behind');
    expect(SQL).toContain('changed the definition length unexpectedly');
  });

  it('asserts the dry-run guard count before it executes anything', () => {
    // The single most important survivor check: if the surgery touched a write
    // path, this refuses rather than reaching the database.
    const guard = SQL.indexOf('does not carry exactly 6 dry-run guards');
    const exec = SQL.indexOf('EXECUTE v_def;');
    expect(guard).toBeGreaterThan(-1);
    expect(guard).toBeLessThan(exec);
  });

  it('asserts every survivor before it executes anything', () => {
    const exec = SQL.indexOf('EXECUTE v_def;');
    expect(SQL.lastIndexOf("RAISE EXCEPTION 'the patched engine")).toBeLessThan(exec);
  });

  it('changes no table, and does not touch the other payment RPCs', () => {
    const sql = code(SQL);
    expect(sql).not.toMatch(/\bALTER TABLE\b/i);
    expect(sql).not.toMatch(/\bCREATE TABLE\b/i);
    expect(sql).not.toMatch(/\bDROP TABLE\b/i);
    for (const fn of ['record_contractor_payment', 'payout_run_mark_paid',
      'create_extra_days_payout']) {
      expect(sql, fn).not.toContain(fn);
    }
    // The two payout screens are NAMED in the COMMENT ON — that is documentation
    // of the shared definition, which is the point. What must not happen is the
    // migration redefining them; #846 owns those two.
    expect(sql).not.toMatch(/CREATE OR REPLACE FUNCTION public\.get_/);
    expect(sql).not.toMatch(/CREATE OR REPLACE FUNCTION public\.payout_rate_at_home/);
  });

  it('states plainly in its own header that it edits a protected function', () => {
    // The owner asked for this to be unmissable in the migration, not only the PR.
    expect(SQL).toContain('THIS EDITS A PROTECTED FUNCTION');
    expect(SQL).toContain('on the protected list');
  });
});
