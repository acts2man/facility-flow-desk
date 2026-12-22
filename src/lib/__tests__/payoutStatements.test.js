import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  STATEMENT_TEMPLATES, STATEMENT_TEMPLATE_IDS, getStatementTemplate, NO_TEMPLATE_MESSAGE, NO_EIN_MESSAGE, fillYear,
} from "@/lib/payoutStatementTemplates";
import {
  buildPayoutStatements, usBankHolidays, nonBusinessDayReason, matchPayPeriod, servicesDescription, payerOf, amountOf,
} from "@/lib/payoutStatementModel";
import { renderPayoutStatementPdf } from "@/lib/payoutStatementPdf";
import { canAccess, canViewPayRates } from "@/lib/permissions";

// ── fixture: the shape of the owner's verification case (2026 YTD, three
// paying companies, one check-register double entry, a late-timesheet split
// period, an early payment, a period mismatch), with neutral names. ─────────

const day = (s, n) => {
  const d = new Date(`${s}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
};
const PAY_PERIODS = [];
for (let i = 0, s = "2025-07-26"; i < 59; i += 1, s = day(s, 14)) {
  PAY_PERIODS.push({ id: `pp${i}`, period_start: s, period_end: day(s, 13), pay_date: day(s, 20) });
}

const LLCS = [
  { llc_id: "LLC-A", name: "Alpha Care LLC", dba_name: null, ein: "11-1111111", principal_address: "1 A St, Sacramento, CA 95823", statement_template_id: "pst-05" },
  { llc_id: "LLC-B", name: "Beta Living LLC", dba_name: null, ein: "22-2222222", principal_address: "2 B St, Sacramento, CA 95823", statement_template_id: "pst-06" },
  { llc_id: "LLC-C", name: "Gamma Homes LLC", dba_name: null, ein: "33-3333333", principal_address: "3 C St, Sacramento, CA 95828", statement_template_id: "pst-09" },
];

let n = 0;
const pay = (llc, pay_date, ps, pe, days, gross, extra = {}) => ({
  id: `p${(n += 1)}`, llc_id: llc, pay_date, period_start: ps, period_end: pe, days, rate: days == null ? null : 160,
  gross, net_amount: gross ?? 2240, status: "recorded", source: "disbursement_backfill", taxable_1099: true, ...extra,
});
const PAYMENTS = [
  pay("LLC-C", "2026-03-27", "2026-03-07", "2026-03-20", 3, 480),
  pay("LLC-A", "2026-03-27", "2026-03-07", "2026-03-20", 5, 800),
  pay("LLC-C", "2026-04-10", "2026-03-21", "2026-04-03", 14, 2240),
  pay("LLC-C", "2026-04-24", "2026-04-04", "2026-04-17", 14, 2240),
  pay("LLC-B", "2026-05-08", "2026-04-18", "2026-05-01", 4, 640),
  pay("LLC-C", "2026-05-08", "2026-04-18", "2026-05-01", 9, 1440),
  pay("LLC-B", "2026-05-22", "2026-05-02", "2026-05-15", 14, 2240),
  pay("LLC-B", "2026-06-02", "2026-05-16", "2026-05-26", 14, 2240),
  pay("LLC-B", "2026-06-19", "2026-05-30", "2026-06-12", 14, 2240),
  pay("LLC-B", "2026-07-02", null, null, null, null, { id: "dup", source: "check_register_backfill" }),
  pay("LLC-B", "2026-07-03", "2026-06-13", "2026-06-26", 14, 2240, { id: "real" }),
  pay("LLC-B", "2026-07-16", "2026-06-27", "2026-07-10", 14, 2240, { source: "manual", status: "cleared" }),
  pay("LLC-B", "2026-07-29", "2026-07-11", "2026-07-24", 14, 2240, { source: "manual", status: "cleared" }),
  pay("LLC-B", "2026-08-13", "2026-07-25", "2026-08-07", 14, 2240, { source: "manual", status: "cleared" }),
  pay("LLC-B", "2026-08-24", "2026-08-08", "2026-08-21", 8, 1280, { source: "manual", status: "cleared" }),
  pay("LLC-B", "2026-08-28", "2026-08-08", "2026-08-21", 6, 960, { source: "check_register_backfill" }),
  pay("LLC-B", "2026-09-07", "2026-08-22", "2026-09-04", 11, 1760, { source: "payments_ui" }),
  pay("LLC-B", "2026-09-25", "2026-09-05", "2026-09-18", 14, 2240, { source: "manual" }),
  pay("LLC-B", "2026-10-02", "2026-09-19", "2026-10-02", 12, 1920, { source: "manual" }),
  pay("LLC-B", "2026-09-30", "2026-09-19", "2026-10-02", 1, 999, { status: "voided" }),
];

const TIMECARDS = [];
const addTc = (a, b, status) => { for (let d = a; d <= b; d = day(d, 1)) TIMECARDS.push({ work_date: d, status, pay_days: 1, llc_id: "LLC-B", rate: 160 }); };
addTc("2026-06-27", "2026-08-21", "paid");
addTc("2026-08-25", "2026-09-18", "paid");
addTc("2026-09-21", "2026-10-02", "paid");
addTc("2026-10-03", "2026-10-15", "approved");

const PERSON = { name: "Test Contractor", role: "caregiver" };
const BASE = {
  person: PERSON, payments: PAYMENTS, llcs: LLCS, payPeriods: PAY_PERIODS, timecards: TIMECARDS,
  range: { mode: "ytd", year: 2026 }, today: "2026-10-19", includeScheduled: true,
};
const decided = (m, choice) => Object.fromEntries(m.duplicates.map((d) => [d.key, choice]));

// ── templates ───────────────────────────────────────────────────────────────

describe("statement template registry", () => {
  it("matches public.payout_statement_template_ids() in the migration", () => {
    const dir = join(process.cwd(), "supabase", "migrations");
    const file = readdirSync(dir).find((f) => f.endsWith("_llc_statement_template.sql"));
    const sql = readFileSync(join(dir, file), "utf8");
    const body = sql.match(/payout_statement_template_ids\(\)[\s\S]*?array\[([\s\S]*?)\]::text\[\]/)[1];
    const ids = [...body.matchAll(/'([^']+)'/g)].map((x) => x[1]);
    expect(ids).toEqual(STATEMENT_TEMPLATE_IDS);
    expect(sql).toMatch(/notify pgrst, 'reload schema'/);
    expect(sql).toMatch(/unique \(statement_template_id\)/);
  });

  it("covers every company in live (20: 15 active + 5 inactive) plus 4 spare", () => {
    expect(STATEMENT_TEMPLATES.length).toBeGreaterThanOrEqual(20 + 4);
  });

  it("every template differs from every other in layout, title, column labels and footer", () => {
    const ts = STATEMENT_TEMPLATES;
    for (let i = 0; i < ts.length; i += 1) {
      for (let j = i + 1; j < ts.length; j += 1) {
        const a = ts[i]; const b = ts[j];
        expect(JSON.stringify(a.layout), `${a.id}/${b.id} layout`).not.toBe(JSON.stringify(b.layout));
        expect(a.words.title, `${a.id}/${b.id} title`).not.toBe(b.words.title);
        expect(JSON.stringify(a.words.labels), `${a.id}/${b.id} labels`).not.toBe(JSON.stringify(b.words.labels));
        expect(a.words.footer.join(" "), `${a.id}/${b.id} footer`).not.toBe(b.words.footer.join(" "));
      }
    }
  });

  it("the three companies of the verification case differ in every column label and footer sentence", () => {
    const [a, b, c] = ["pst-05", "pst-06", "pst-09"].map(getStatementTemplate);
    for (const k of Object.keys(a.words.labels)) {
      expect(new Set([a.words.labels[k], b.words.labels[k], c.words.labels[k]]).size, k).toBe(3);
    }
    for (let s = 0; s < 3; s += 1) {
      expect(new Set([a.words.footer[s], b.words.footer[s], c.words.footer[s]]).size).toBe(3);
    }
    expect(new Set([a.layout.header, b.layout.header, c.layout.header]).size).toBe(3);
    expect(new Set([a.words.calendarNote, b.words.calendarNote, c.words.calendarNote]).size).toBe(3);
  });

  it("every footer keeps the three meanings", () => {
    for (const t of STATEMENT_TEMPLATES) {
      const [noTax, info, official] = t.words.footer.map((s) => fillYear(s, 2026));
      expect(noTax).toMatch(/withh[oe]ld|taken out|deducted/i);
      expect(info).toMatch(/1099-NEC/);
      expect(info).toMatch(/not|does not/i);
      expect(official).toMatch(/January 31, 2027/);
      expect(official).toMatch(/1099-NEC/);
      for (const f of ["Fonts", "heading", "body"]) expect(t.fonts.heading && t.fonts.body, f).toBeTruthy();
      expect(["helvetica", "times", "courier"]).toContain(t.fonts.heading);
      expect(["helvetica", "times", "courier"]).toContain(t.fonts.body);
    }
  });

  it("no section heading implies contract terms (the details block only holds the statement period and date)", () => {
    const contractish = /\b(terms?|engagement|agreement|contract)\b/i;
    for (const t of STATEMENT_TEMPLATES) {
      expect(t.words.sections.details, t.id).not.toMatch(contractish);
      for (const [key, heading] of Object.entries(t.words.sections)) {
        // The payee heading may name the payee as a contractor ("Independent Contractor"); nothing may say "terms" or "agreement".
        expect(heading, `${t.id} ${key}`).not.toMatch(/\b(terms?|agreement|engagement)\b/i);
      }
    }
    expect(getStatementTemplate("pst-06").words.sections.details).toBe("Statement Info");
  });

  it("an unknown or missing template id blocks generation", () => {
    expect(getStatementTemplate(null)).toBeNull();
    expect(getStatementTemplate("pst-99")).toBeNull();
    expect(NO_TEMPLATE_MESSAGE).toBe("Assign a statement template to this company first.");
  });
});

// ── model ───────────────────────────────────────────────────────────────────

describe("buildPayoutStatements — verification case", () => {
  const first = buildPayoutStatements(BASE);

  it("flags the check-register $2,240 pair (07/02 vs 07/03) and nothing else", () => {
    expect(first.duplicates).toHaveLength(1);
    const d = first.duplicates[0];
    expect(d.suspect.id).toBe("dup");
    expect(d.suspect.pay_date).toBe("2026-07-02");
    expect(d.other.pay_date).toBe("2026-07-03");
    expect(d.amount).toBe(2240);
    expect(first.unresolvedDuplicates).toBe(1);
  });

  it("drops nothing until staff decide; 'Include anyway' keeps both rows", () => {
    const inc = buildPayoutStatements({ ...BASE, duplicateDecisions: decided(first, "include") });
    const b = inc.statements.find((s) => s.llcId === "LLC-B");
    expect(b.rows).toHaveLength(14);
    expect(b.total).toBe(26720);
    expect(first.statements.find((s) => s.llcId === "LLC-B").rows).toHaveLength(14);
  });

  const m = buildPayoutStatements({ ...BASE, duplicateDecisions: decided(first, "exclude") });
  const byLlc = Object.fromEntries(m.statements.map((s) => [s.llcId, s]));

  it("one statement per paying company with the expected totals", () => {
    expect(m.statements.map((s) => s.llcId).sort()).toEqual(["LLC-A", "LLC-B", "LLC-C"]);
    expect(byLlc["LLC-B"].total).toBe(24480);
    expect(byLlc["LLC-C"].total).toBe(6400);
    expect(byLlc["LLC-A"].total).toBe(800);
    expect(m.unresolvedDuplicates).toBe(0);
  });

  it("Payout Date is the pay_period pay date; Payment Issued is the payment's own date", () => {
    const r = byLlc["LLC-B"].rows.find((x) => x.periodStart === "2026-09-19");
    expect(r).toMatchObject({ payoutDate: "2026-10-09", issued: "2026-10-02", periodEnd: "2026-10-02", amount: 1920 });
  });

  it("keeps two payments for the same period as two rows", () => {
    const rows = byLlc["LLC-B"].rows.filter((x) => x.periodStart === "2026-08-08");
    expect(rows.map((x) => [x.issued, x.amount])).toEqual([["2026-08-24", 1280], ["2026-08-28", 960]]);
    expect(rows.every((x) => x.payoutDate === "2026-08-28")).toBe(true);
  });

  it("uses the pay period, not the payment's own period, and lists the mismatch", () => {
    const r = byLlc["LLC-B"].rows.find((x) => x.issued === "2026-06-02");
    expect([r.periodStart, r.periodEnd, r.payoutDate]).toEqual(["2026-05-16", "2026-05-29", "2026-06-05"]);
    expect(m.mismatches.map((x) => x.issued)).toEqual(["2026-06-02"]);
  });

  it("never includes voided rows", () => {
    expect(byLlc["LLC-B"].rows.some((x) => x.amount === 999)).toBe(false);
  });

  it("adds the scheduled row from approved timecards, outside the total", () => {
    expect(byLlc["LLC-B"].scheduled).toEqual({
      payoutDate: "2026-10-23", periodStart: "2026-10-03", periodEnd: "2026-10-16", days: 13, rate: 160, amount: 2080,
      approvedThrough: "2026-10-15", pending: null,
    });
    expect(byLlc["LLC-A"].scheduled).toBeNull();
    expect(byLlc["LLC-C"].scheduled).toBeNull();
    const off = buildPayoutStatements({ ...BASE, includeScheduled: false, duplicateDecisions: decided(first, "exclude") });
    expect(off.statements.every((s) => s.scheduled === null)).toBe(true);
  });

  it("calendar lists every pay date in the tax year; holiday pay dates are flagged, not moved", () => {
    expect(m.calendar).toHaveLength(26);
    expect(m.calendar.every((c) => c.payDate.startsWith("2026"))).toBe(true);
    const flags = Object.fromEntries(m.holidayFlags.map((f) => [f.payDate, f.reason]));
    expect(flags["2027-01-01"]).toBe("New Year's Day");
    expect(flags["2026-06-19"]).toBe("Juneteenth");
    expect(m.calendar.find((c) => c.payDate === "2026-06-19")).toBeTruthy();
  });

  it("the scheduled row uses the timecards' home rate (payout_rate_at_home), never a guess", () => {
    const noRate = TIMECARDS.map((t) => (t.status === "approved" && t.work_date === "2026-10-05" ? { ...t, rate: null } : t));
    const x = buildPayoutStatements({ ...BASE, timecards: noRate, duplicateDecisions: decided(first, "exclude") });
    const b = x.statements.find((s) => s.llcId === "LLC-B");
    expect(b.scheduled).toBeNull();
    expect(b.warnings.join(" ")).toMatch(/no pay rate/);
    const mixed = TIMECARDS.map((t) => (t.status === "approved" && t.work_date === "2026-10-05" ? { ...t, rate: 200 } : t));
    const y = buildPayoutStatements({ ...BASE, timecards: mixed, duplicateDecisions: decided(first, "exclude") });
    expect(y.statements.find((s) => s.llcId === "LLC-B").scheduled).toMatchObject({ days: 13, rate: null, amount: 12 * 160 + 200 });
  });

  it("the scheduled row names the approved-through date and the pending timecards, without changing the approved line", () => {
    const sched = (timecards) => buildPayoutStatements({ ...BASE, timecards, duplicateDecisions: decided(first, "exclude") })
      .statements.find((s) => s.llcId === "LLC-B").scheduled;
    const tc = (work_date, status, extra = {}) => ({ work_date, status, pay_days: 1, llc_id: "LLC-B", rate: 160, ...extra });
    const approvedLine = { days: 13, rate: 160, amount: 2080, approvedThrough: "2026-10-15" };

    // No pending cards → pending null.
    expect(sched(TIMECARDS)).toMatchObject({ ...approvedLine, pending: null });

    // Pending cards in the period (and one outside it, and one at another company) → counted separately.
    const withPending = [...TIMECARDS, tc("2026-10-16", "pending"), tc("2026-10-14", "pending", { pay_days: 0.5 }),
      tc("2026-10-17", "pending"), tc("2026-10-16", "pending", { llc_id: "LLC-A" })];
    expect(sched(withPending)).toMatchObject({ ...approvedLine, pending: { days: 1.5, rate: 160, amount: 240 } });

    // A rejected card changes nothing; a zero-day approved card does not move approvedThrough.
    expect(sched([...TIMECARDS, tc("2026-10-16", "rejected"), tc("2026-10-16", "approved", { pay_days: 0 })]))
      .toEqual(sched(TIMECARDS));

    // Mixed pending rates → rate null, amount still summed; a pending day with no rate → amount null.
    expect(sched([...TIMECARDS, tc("2026-10-16", "pending"), tc("2026-10-15", "pending", { rate: 200 })]).pending)
      .toEqual({ days: 2, rate: null, amount: 360 });
    expect(sched([...TIMECARDS, tc("2026-10-16", "pending", { rate: null })]).pending)
      .toEqual({ days: 1, rate: null, amount: null });

    // Pending days alone never make the box appear.
    const onlyPending = TIMECARDS.map((t) => (t.status === "approved" ? { ...t, status: "pending" } : t));
    expect(sched(onlyPending)).toBeNull();
  });

  it("only taxable_1099 rows count toward the total", () => {
    const payments = [...PAYMENTS, pay("LLC-A", "2026-04-10", "2026-03-21", "2026-04-03", 1, 100, { taxable_1099: false })];
    const x = buildPayoutStatements({ ...BASE, payments, duplicateDecisions: decided(first, "exclude") });
    const a = x.statements.find((s) => s.llcId === "LLC-A");
    expect(a.rows).toHaveLength(2);
    expect(a.total).toBe(800);
    expect(a.hasNonTaxable).toBe(true);
  });

  it("a company without a template is blocked", () => {
    const llcs = LLCS.map((l) => (l.llc_id === "LLC-A" ? { ...l, statement_template_id: null } : l));
    const x = buildPayoutStatements({ ...BASE, llcs, duplicateDecisions: decided(first, "exclude") });
    expect(x.statements.find((s) => s.llcId === "LLC-A")).toMatchObject({ blocked: true, blockReason: NO_TEMPLATE_MESSAGE });
    expect(x.statements.find((s) => s.llcId === "LLC-B")).toMatchObject({ blocked: false, blockReason: null });
  });

  it("a company without an EIN is blocked with the owner's message, never printed as 'Not on file'", () => {
    const llcs = LLCS.map((l) => (l.llc_id === "LLC-A" ? { ...l, ein: "  " } : l));
    const x = buildPayoutStatements({ ...BASE, llcs, duplicateDecisions: decided(first, "exclude") });
    const a = x.statements.find((s) => s.llcId === "LLC-A");
    expect(a).toMatchObject({ blocked: true, blockReason: "Add this company's EIN before printing statements." });
    expect(NO_EIN_MESSAGE).toBe("Add this company's EIN before printing statements.");
    expect(a.warnings.join(" ")).toContain(NO_EIN_MESSAGE);
    const person = { name: PERSON.name, services: servicesDescription(PERSON.role) };
    expect(() => renderPayoutStatementPdf({ statement: a, person, model: x })).toThrow(NO_EIN_MESSAGE);
    const src = readFileSync(join(process.cwd(), "src", "lib", "payoutStatementPdf.js"), "utf8");
    expect(src).not.toMatch(/Not on file/);
  });

  it("a payer whose legal name contains the parent name still prints, with an on-screen warning", () => {
    const llcs = LLCS.map((l) => (l.llc_id === "LLC-A" ? { ...l, name: "Sacramento Senior Care LLC" } : l));
    const x = buildPayoutStatements({ ...BASE, llcs, duplicateDecisions: decided(first, "exclude") });
    const a = x.statements.find((s) => s.llcId === "LLC-A");
    expect(a.blocked).toBe(false);
    expect(a.warnings.join(" ")).toMatch(/Sacramento Senior Care/);
  });

  it("single pay period and custom range", () => {
    const pp = PAY_PERIODS.find((p) => p.period_start === "2026-08-08");
    const one = buildPayoutStatements({ ...BASE, range: { mode: "period", payPeriodId: pp.id }, duplicateDecisions: decided(first, "exclude") });
    expect(one.statements).toHaveLength(1);
    expect(one.statements[0].rows.map((r) => r.amount)).toEqual([1280, 960]);
    const r = buildPayoutStatements({ ...BASE, range: { mode: "range", from: "2026-03-01", to: "2026-03-31" } });
    expect(r.statements.map((s) => s.total).sort()).toEqual([480, 800]);
    expect(buildPayoutStatements({ ...BASE, range: { mode: "range", from: "2025-12-01", to: "2026-01-31" } }).error).toMatch(/one tax year/);
  });
});

describe("helpers", () => {
  it("bank holidays follow the Federal Reserve rules", () => {
    const h2026 = usBankHolidays(2026);
    expect(h2026.get("2026-07-03")).toBeUndefined(); // July 4 on Saturday: not observed
    expect(h2026.get("2026-11-26")).toBe("Thanksgiving Day");
    expect(usBankHolidays(2028).get("2028-12-25")).toBe("Christmas Day");
    expect(usBankHolidays(2023).get("2023-01-02")).toBe("New Year's Day"); // Sunday -> Monday
    expect(nonBusinessDayReason("2026-10-17")).toBe("Saturday");
    expect(nonBusinessDayReason("2026-10-23")).toBeNull();
  });

  it("matches a payment with no period by the nearest pay date", () => {
    const { pp, how } = matchPayPeriod({ pay_date: "2026-07-02" }, PAY_PERIODS);
    expect(how).toBe("pay_date");
    expect(pp.pay_date).toBe("2026-07-03");
  });

  it("services and payer", () => {
    expect(servicesDescription("caregiver")).toBe("Caregiving services");
    expect(servicesDescription("something_else")).toBe("Contracted services");
    expect(payerOf({ name: "Legal Co LLC", dba_name: "Trade Name", ein: "1" })).toMatchObject({ displayName: "Trade Name", legalName: "Legal Co LLC", dba: "Trade Name" });
    expect(servicesDescription("licensee")).toBe("Care home services");
    // Owner decision 2026-10-31: the payer block never carries an address.
    const payer = payerOf({ name: "Legal Co LLC", ein: "1", principal_address: "7000 Franklin Blvd, Suite 140" });
    expect(payer).not.toHaveProperty("address");
    expect(Object.keys(payer).sort()).toEqual(["dba", "displayName", "ein", "legalName"]);
  });
});

// ── PDF ─────────────────────────────────────────────────────────────────────

describe("renderPayoutStatementPdf", () => {
  const first = buildPayoutStatements(BASE);
  const m = buildPayoutStatements({ ...BASE, duplicateDecisions: decided(first, "exclude") });
  const person = { name: PERSON.name, services: servicesDescription(PERSON.role) };
  const texts = Object.fromEntries(m.statements.map((st) => [st.llcId, renderPayoutStatementPdf({ statement: st, person, model: m }).output()]));

  it("prints the facts on every template, and never an LLC code", () => {
    for (const st of m.statements) {
      const out = texts[st.llcId];
      const t = st.template;
      expect(out).toContain(st.payer.displayName);
      expect(out).not.toContain("Legal name");
      expect(out).toContain(`EIN: ${st.payer.ein}`);
      expect(out).toContain(PERSON.name);
      expect(out).toContain("Caregiving services");
      expect(out).toContain(t.words.title.split(" ")[0]);
      expect(out).toContain(t.words.labels.payoutDate);
      expect(out).toContain(t.words.labels.issued);
      expect(out).not.toMatch(/LLC-[A-Z0-9]/);
      // No payer address, ever (owner decision 2026-10-31).
      for (const llc of LLCS) expect(out, t.id).not.toContain(llc.principal_address);
      expect(out, t.id).not.toContain("Franklin");
      expect(out, t.id).not.toMatch(/licensee/i);
    }
    expect(texts["LLC-B"]).toContain("$24,480.00");
    expect(texts["LLC-B"]).toContain("10/23/2026");
    expect(texts["LLC-B"]).toContain("Scheduled");
    expect(texts["LLC-C"]).toContain("$6,400.00");
    expect(texts["LLC-A"]).toContain("$800.00");
  });

  it("the scheduled box always names the approved-through date; the Pending approval line only when pending is set", () => {
    // The note wraps onto several lines; join the PDF's text runs so a sentence can be matched whole.
    const pdfText = (raw) => [...raw.matchAll(/\((.*?)\) Tj/g)].map((x) => x[1]).join(" ").replace(/\s+/g, " ");
    const b = m.statements.find((st) => st.llcId === "LLC-B");
    for (const template of STATEMENT_TEMPLATES) {
      const plain = pdfText(renderPayoutStatementPdf({ statement: { ...b, template }, person, model: m }).output());
      expect(plain, template.id).toContain("Includes approved timecards through 10/15/2026");
      expect(plain, template.id).not.toContain("Pending approval");
      const pending = { ...b, template, scheduled: { ...b.scheduled, pending: { days: 2, rate: 160, amount: 320 } } };
      const out = pdfText(renderPayoutStatementPdf({ statement: pending, person, model: m }).output());
      expect(out, template.id).toContain("Pending approval");
      expect(out, template.id).toContain("$320.00");
      expect(out, template.id).toContain("Includes approved timecards through 10/15/2026");
      // Mixed pending rates print "—", never "$0.00".
      const mixed = { ...b, template, scheduled: { ...b.scheduled, pending: { days: 2, rate: null, amount: null } } };
      const mixedOut = pdfText(renderPayoutStatementPdf({ statement: mixed, person, model: m }).output());
      expect(mixedOut, template.id).not.toContain("$0.00");
    }
  });

  it("the title stays on one line on every template (a wrapped second line lands on the rule), even beside a long company name", () => {
    for (const name of ["Legacy Senior Care LLC", "Golden Legacy Senior Care and Assisted Living Homes"]) {
      for (const template of STATEMENT_TEMPLATES) {
        const statement = { ...m.statements[0], template, payer: { ...m.statements[0].payer, displayName: name } };
        const out = renderPayoutStatementPdf({ statement, person, model: m }).output();
        const title = template.words.title;
        expect(out.includes(`(${title})`) || out.includes(`(${title.toUpperCase()})`), `${template.id} / ${name}`).toBe(true);
      }
    }
  });

  it("never prints a legal name or a 'Legal name:' line, even when the company has a trade name", () => {
    const statement = {
      ...m.statements[0],
      payer: { ...m.statements[0].payer, displayName: "Golden Legacy Senior Care", dba: "Golden Legacy Senior Care", legalName: "Diana Garcia (Sole Proprietor)" },
    };
    for (const template of STATEMENT_TEMPLATES) {
      const out = renderPayoutStatementPdf({ statement: { ...statement, template }, person, model: m }).output();
      expect(out, template.id).toContain("Golden Legacy Senior Care");
      expect(out, template.id).not.toContain("Legal name");
      expect(out, template.id).not.toContain("Sole Proprietor");
    }
  });

  it("refuses to render without a template", () => {
    const st = { ...m.statements[0], template: null };
    expect(() => renderPayoutStatementPdf({ statement: st, person, model: m })).toThrow(NO_TEMPLATE_MESSAGE);
  });
});

// ── access ──────────────────────────────────────────────────────────────────

describe("/payout-statements access = the Payroll tier, no wider", () => {
  const path = "/payout-statements";
  it.each([
    ["app_manager", true], ["executive_director", true], ["office_manager", true],
    ["accounting_manager", false], ["compliance_manager", false], ["resident_services_coordinator", false],
    ["home_director", false], ["caregiver", false], ["it_department", false], ["placement_coordinator", false],
  ])("%s → %s, same as /form-1099-report", (role, allowed) => {
    expect(canAccess(role, "user", path, [], [])).toBe(allowed);
    expect(canAccess(role, "user", path, [], [])).toBe(canAccess(role, "user", "/form-1099-report", [], []));
    expect(canViewPayRates(role)).toBe(allowed);
  });

  it("a Payroll tab grant opens it exactly as it opens /form-1099-report", () => {
    expect(canAccess("accounting_manager", "user", path, [], ["Payroll"]))
      .toBe(canAccess("accounting_manager", "user", "/form-1099-report", [], ["Payroll"]));
  });

  it("the page is wrapped in PayrollAccessGuard", () => {
    const src = readFileSync(join(process.cwd(), "src", "pages", "PayoutStatements.jsx"), "utf8");
    expect(src).toMatch(/<PayrollAccessGuard>\s*<PayoutStatementsContent \/>\s*<\/PayrollAccessGuard>/);
    expect(src).not.toMatch(/\.(insert|update|delete|upsert)\(/);
  });
});

// ── one page ────────────────────────────────────────────────────────────────

describe("every template fits one page", () => {
  const first = buildPayoutStatements(BASE);
  const m = buildPayoutStatements({ ...BASE, duplicateDecisions: decided(first, "exclude") });
  const person = { name: PERSON.name, services: servicesDescription(PERSON.role) };
  const kirkLike = m.statements.find((s) => s.llcId === "LLC-B");

  it("the verification case (13 rows + scheduled row + 26-date calendar) is one page on all 24 templates", () => {
    expect(kirkLike.rows).toHaveLength(13);
    expect(kirkLike.scheduled).not.toBeNull();
    expect(m.calendar).toHaveLength(26);
    for (const template of STATEMENT_TEMPLATES) {
      const doc = renderPayoutStatementPdf({ statement: { ...kirkLike, template }, person, model: m });
      expect(doc.getNumberOfPages(), template.id).toBe(1);
    }
  });

  it("the worst case (15 rows incl. a non-taxable one, DBA + legal name, scheduled + pending rows, 27-date calendar) is one page on all 24 templates", () => {
    const extra = [
      { ...kirkLike.rows[0], id: "x1", issued: "2026-10-05", amount: 2240, days: 14 },
      { ...kirkLike.rows[0], id: "x2", issued: "2026-10-06", amount: 100, days: 1, taxable: false },
    ];
    const statement = {
      ...kirkLike,
      rows: [...kirkLike.rows, ...extra],
      hasNonTaxable: true,
      scheduled: { ...kirkLike.scheduled, pending: { days: 3.5, rate: null, amount: 610 } },
      payer: {
        ...kirkLike.payer,
        displayName: "Golden Legacy Senior Care and Assisted Living Homes",
        dba: "Golden Legacy Senior Care and Assisted Living Homes",
        legalName: "Diana Garcia Northern California Residential Care (Sole Proprietor)",
      },
    };
    const model = { ...m, calendar: [...m.calendar, { payDate: "2026-12-31", periodStart: "2026-12-12", periodEnd: "2026-12-25" }] };
    expect(statement.rows).toHaveLength(15);
    expect(model.calendar).toHaveLength(27);
    for (const template of STATEMENT_TEMPLATES) {
      const doc = renderPayoutStatementPdf({ statement: { ...statement, template }, person, model });
      expect(doc.getNumberOfPages(), template.id).toBe(1);
      // Nothing dropped: every row amount, the calendar's last date and the footer are on the page.
      const out = doc.output();
      expect(out, template.id).toContain("12/31/2026");
      expect(out, template.id).toContain("$100.00");
      expect(out, template.id).toContain("1099-NEC");
      expect(out, template.id).toContain("Pending approval");
    }
  });
});

describe("statement amount = paid before loan deductions (same rule as form_1099_report_rows)", () => {
  it("adds the loan installment back and ignores gross", () => {
    expect(amountOf({ gross: 1900, net_amount: 2260, loan_deduction: 0 })).toBe(2260);
    expect(amountOf({ gross: 800, net_amount: 700, loan_deduction: 100 })).toBe(800);
    expect(amountOf({ gross: 0, net_amount: 500 })).toBe(500);
    expect(amountOf({ gross: null, net_amount: 2240, loan_deduction: null })).toBe(2240);
  });
  it("the 1099 report migration uses the same sum", () => {
    const sql = readFileSync(join(process.cwd(), "supabase/migrations/20261222084300_form_1099_amount_before_loan.sql"), "utf8");
    expect(sql).toContain("cp.net_amount + COALESCE(cp.loan_deduction, 0) AS amount");
  });
});
