import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  form1099FilingThreshold, maskTin, formatEin, normalizeEin, parseUsAddress, recipientReadiness, statusLabel,
  payerReadiness, groupByCompany, IRIS_COLUMNS, IRIS_TEMPLATE_VERIFIED, IRIS_MAX_RECORDS_PER_FILE, buildIrisRows,
  irisCsvFiles, irisFileName, buildCopyBContent, cleanName, cleanAddress, copyBBlocker, irisExportBlocker,
  recipientAddressValid, FIRST_YEAR_WITHOUT_FLOOR,
} from "@/lib/form1099Filing";
import { renderCopyBPdf, renderCompanyCopyBPdf } from "@/lib/form1099CopyBPdf";
import { canAccess } from "@/lib/permissions";

const ROOT = process.cwd();
const read = (p) => readFileSync(join(ROOT, p), "utf8");
const MIGRATION = read("supabase/migrations/20261224210000_form_1099_filing.sql");

// Invented fixture data only: no real names, numbers or addresses.
const COMPANY_ROW = {
  llc_id: "LLC-A", payer_name: "Example Care LLC", payer_dba: null, payer_ein: "12-3456789",
  payer_address: "100 Main St, Suite 2, Sampletown, CA 95000", payer_phone: "(555) 010-0000", payer_known: true,
};
const recip = (over = {}) => ({
  ...COMPANY_ROW, form_type: "nec", vendor_id: "v1", staff_id: null, recipient_name: "Pat Example",
  recipient_legal_name: "Pat Example", amount: 2500, threshold: 2000, meets_threshold: true, has_w9: true,
  tax_id_type: "ssn", tax_id_last4: "4321", has_tin: true, tin_unreadable: false,
  address_street: "1 Elm Rd", address_city: "Sampletown", address_state: "CA", address_zip: "95001", ...over,
});

describe("threshold", () => {
  it("$600 through 2025, $2,000 from 2026", () => {
    expect(form1099FilingThreshold(2024)).toBe(600);
    expect(form1099FilingThreshold(2025)).toBe(600);
    expect(form1099FilingThreshold(2026)).toBe(2000);
    expect(form1099FilingThreshold("2026")).toBe(2000);
  });
  it("no floor is known from 2027 on (inflation-adjusted): null, never a silent $2,000", () => {
    expect(FIRST_YEAR_WITHOUT_FLOOR).toBe(2027);
    expect(form1099FilingThreshold(2027)).toBeNull();
    expect(form1099FilingThreshold("2030")).toBeNull();
    expect(form1099FilingThreshold("abc")).toBeNull();
  });
  it("the SQL side agrees: filing rows return no floor and the export refuses from 2027", () => {
    expect(MIGRATION).toMatch(/case when p_tax_year >= 2027 then null\s+else public\.form_1099_threshold\(p_tax_year\) end\s+as threshold/);
    expect(MIGRATION).toMatch(/if p_tax_year >= 2027 then\s+return jsonb_build_object\('error', 'threshold_not_set'\)/);
  });
  it("the page blocks a year with no floor", () => {
    const src = read("src/pages/Form1099Filing.jsx");
    expect(src).toMatch(/threshold == null \? \(/);
    expect(src).toMatch(/No 1099 reporting floor is set for \{year\} yet/);
  });
  it("mirrors public.form_1099_threshold()", () => {
    const file = readdirSync(join(ROOT, "supabase/migrations")).find((f) => f.startsWith("20261002194233"));
    expect(read(`supabase/migrations/${file}`)).toMatch(/WHEN p_tax_year >= 2026 THEN 2000::numeric ELSE 600::numeric/);
  });
});

describe("TIN masking and EIN format", () => {
  it("shows only the last four", () => {
    expect(maskTin("4321", "ssn")).toBe("XXX-XX-4321");
    expect(maskTin("4321", "itin")).toBe("XXX-XX-4321");
    expect(maskTin("4321", "ein")).toBe("XX-XXX4321");
    expect(maskTin("4321", null)).toBe("*****4321");
    expect(maskTin("", "ssn")).toBe("");
    expect(maskTin("123456789", "ssn")).toBe("XXX-XX-6789");
  });
  it("EIN normalises to nine digits", () => {
    expect(normalizeEin("12-3456789")).toBe("123456789");
    expect(normalizeEin("1234")).toBeNull();
    expect(formatEin("123456789")).toBe("12-3456789");
    expect(formatEin(null)).toBe("");
  });
});

describe("company address parsing", () => {
  it("street, optional suite, city, ST zip", () => {
    expect(parseUsAddress("100 Main St, Sampletown, CA 95000")).toEqual({ street: "100 Main St", city: "Sampletown", state: "CA", zip: "95000" });
    expect(parseUsAddress("100 Main St, Suite 2, Sampletown, ca 95000-1234")).toEqual({ street: "100 Main St, Suite 2", city: "Sampletown", state: "CA", zip: "95000-1234" });
  });
  it("incomplete addresses are null", () => {
    expect(parseUsAddress("")).toBeNull();
    expect(parseUsAddress("100 Main St, Sampletown")).toBeNull();
    expect(parseUsAddress("100 Main St, Sampletown, California")).toBeNull();
  });
});

describe("recipient readiness", () => {
  it("ready when TIN, address and W-9 are all there", () => {
    const r = recipientReadiness(recip());
    expect(r).toEqual({ ready: true, missing: [] });
    expect(statusLabel(r)).toBe("Ready");
  });
  it("lists each missing item in a fixed order", () => {
    const r = recipientReadiness(recip({ has_tin: false, address_zip: "", has_w9: false }));
    expect(r.missing).toEqual(["TIN", "address", "W-9"]);
    expect(statusLabel(r)).toBe("Missing: TIN / address / W-9");
  });
  it("an unreadable stored TIN must be re-entered", () => {
    expect(recipientReadiness(recip({ has_tin: false, tin_unreadable: true })).missing).toEqual(["TIN (re-enter)"]);
  });
  it("no vendor record", () => {
    expect(recipientReadiness(recip({ vendor_id: null })).missing[0]).toBe("vendor record");
  });
  it("a TIN without a TIN type is not ready", () => {
    expect(recipientReadiness(recip({ tax_id_type: null })).missing).toEqual(["TIN type"]);
    expect(recipientReadiness(recip({ tax_id_type: "  " })).missing).toEqual(["TIN type"]);
  });
  it("ZIP must be 5 digits or ZIP+4, state two letters", () => {
    for (const zip of ["95001", "95001-1234", "950011234"]) expect(recipientAddressValid(recip({ address_zip: zip }))).toBe(true);
    for (const zip of ["9500", "95001-12", "ABCDE", "95001 1234"]) {
      expect(recipientReadiness(recip({ address_zip: zip })).missing).toEqual(["address (ZIP or state format)"]);
    }
    expect(recipientReadiness(recip({ address_state: "Calif" })).missing).toEqual(["address (ZIP or state format)"]);
    expect(recipientReadiness(recip({ address_state: "ca" })).ready).toBe(true);
  });
  it("the SQL export checks the same ZIP / state patterns and the TIN type", () => {
    const exp = MIGRATION.split(/create or replace function public\.form_1099_iris_export/i)[1];
    expect(exp).toContain("r.address_zip !~ '^[0-9]{5}(-?[0-9]{4})?$'");
    expect(exp).toContain("r.address_state !~ '^[A-Za-z]{2}$'");
    expect(exp).toMatch(/'tin_type_missing'/);
  });
});

describe("payer readiness", () => {
  it("EIN, legal name and address block; phone only warns", () => {
    expect(payerReadiness(COMPANY_ROW)).toEqual({ ready: true, missing: [], warnings: [] });
    const p = payerReadiness({ ...COMPANY_ROW, payer_ein: null, payer_name: "", payer_address: null, payer_phone: null });
    expect(p.ready).toBe(false);
    expect(p.missing).toEqual(["EIN", "legal name", "address"]);
    expect(p.warnings).toEqual(["phone (printed on Copy B)"]);
    expect(payerReadiness({ ...COMPANY_ROW, payer_known: false }).missing).toContain("company record");
  });
});

describe("groupByCompany applies the floor per paying company", () => {
  const rows = [
    recip({ vendor_id: "v1", amount: 2500 }),
    recip({ vendor_id: "v2", amount: 1500, meets_threshold: false }),
    recip({ llc_id: "LLC-B", payer_name: "Other Example LLC", vendor_id: "v1", amount: 2100, has_w9: false }),
  ];
  const g = groupByCompany(rows);
  it("one entry per company, sorted by id", () => {
    expect(g.map((c) => c.llc_id)).toEqual(["LLC-A", "LLC-B"]);
  });
  it("below-floor rows are counted, not listed", () => {
    expect(g[0].recipients).toHaveLength(1);
    expect(g[0].belowFloor).toBe(1);
    expect(g[0].total).toBe(2500);
  });
  it("ready counts follow recipient readiness", () => {
    expect(g[0].readyCount).toBe(1);
    expect(g[1].readyCount).toBe(0);
  });
});

describe("IRIS data file", () => {
  it("is flagged as not checked against the official template", () => {
    expect(IRIS_TEMPLATE_VERIFIED).toBe(false);
    expect(IRIS_MAX_RECORDS_PER_FILE).toBe(100);
  });
  it("column order is pinned", () => {
    expect(IRIS_COLUMNS).toEqual([
      "Form Type", "Tax Year", "Payer TIN Type", "Payer TIN", "Payer Name", "Payer Address", "Payer City",
      "Payer State", "Payer ZIP", "Payer Phone", "Recipient TIN Type", "Recipient TIN", "Recipient Name",
      "Recipient Address", "Recipient City", "Recipient State", "Recipient ZIP", "Account Number",
      "Box 1 Amount", "Box 4 Federal Income Tax Withheld",
    ]);
  });
  const company = groupByCompany([
    recip({ vendor_id: "v1" }),
    recip({ vendor_id: "v2", recipient_legal_name: "No Address", address_street: "" }),
    recip({ vendor_id: "v3", recipient_legal_name: "No Tin", has_tin: false }),
  ])[0];
  it("rows line up with the columns and leave out what cannot be filed", () => {
    const tins = [{ vendor_id: "v1", form_type: "nec", tin: "111-22-3333", tin_type: "ssn" }];
    const { rows, excluded } = buildIrisRows({ company, year: 2026, formType: "nec", tins });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveLength(IRIS_COLUMNS.length);
    const at = (name) => rows[0][IRIS_COLUMNS.indexOf(name)];
    expect(at("Form Type")).toBe("1099-NEC");
    expect(at("Payer TIN")).toBe("123456789");
    expect(at("Payer Address")).toBe("100 Main St Suite 2");
    expect(at("Payer City")).toBe("Sampletown");
    expect(at("Payer ZIP")).toBe("95000");
    expect(at("Recipient TIN")).toBe("111223333");
    expect(at("Recipient TIN Type")).toBe("SSN");
    expect(at("Box 1 Amount")).toBe("2500.00");
    expect(excluded.map((e) => e.reason).sort()).toEqual(["TIN missing", "address missing"]);
  });
  it("without TINs the TIN column is blank and nobody is left out for a TIN", () => {
    const { rows, excluded } = buildIrisRows({ company, year: 2026, formType: "nec", tins: null });
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r[IRIS_COLUMNS.indexOf("Recipient TIN")]).toBe("");
    expect(excluded.map((e) => e.reason)).toEqual(["address missing"]);
    expect(irisFileName({ company, year: 2026, formType: "nec", part: 1, parts: 1, withTins: false })).toMatch(/NO-TINS-not-uploadable\.csv$/);
  });
  it("splits at the record limit, header on every file", () => {
    const row = new Array(IRIS_COLUMNS.length).fill("x");
    const files = irisCsvFiles(new Array(201).fill(row));
    expect(files).toHaveLength(3);
    for (const f of files) expect(f.split("\r\n")[0]).toBe(IRIS_COLUMNS.join(","));
    expect(files[0].trim().split("\r\n")).toHaveLength(101);
    expect(files[2].trim().split("\r\n")).toHaveLength(2);
  });
  it("cleaning strips characters the upload is sensitive to", () => {
    expect(cleanName("O'Neil, Pat & Co.")).toBe("O Neil Pat & Co");
    expect(cleanAddress('1 "A" St, Apt 4')).toBe("1 A St Apt 4");
  });
});

describe("print and export blockers", () => {
  const good = groupByCompany([recip({ vendor_id: "v1" }), recip({ vendor_id: "v2", has_w9: false })])[0];
  it("a ready company and recipient can print", () => {
    expect(copyBBlocker(good)).toBeNull();
    expect(copyBBlocker(good, good.recipients.find((r) => r.vendor_id === "v1"))).toBeNull();
  });
  it("a recipient who is not ready cannot print, and says why", () => {
    expect(copyBBlocker(good, good.recipients.find((r) => r.vendor_id === "v2"))).toBe("Recipient missing: W-9");
  });
  it("a company that is not ready blocks every copy", () => {
    const bad = groupByCompany([recip({ payer_ein: "" })])[0];
    expect(copyBBlocker(bad)).toBe("Company missing: EIN");
    expect(copyBBlocker(bad, bad.recipients[0])).toBe("Company missing: EIN");
  });
  it("an unknown company (e.g. UNASSIGNED) cannot export", () => {
    const unk = groupByCompany([recip({ llc_id: "UNASSIGNED", payer_name: null, payer_ein: null, payer_address: null, payer_known: false })])[0];
    expect(irisExportBlocker(unk)).toMatch(/no company on file/);
    expect(irisExportBlocker(good)).toBeNull();
    expect(irisExportBlocker(groupByCompany([recip({ payer_address: "" })])[0])).toBe("Company missing: address");
  });
  it("the SQL export refuses an unknown company before the PIN", () => {
    const exp = MIGRATION.split(/create or replace function public\.form_1099_iris_export/i)[1];
    const unknownAt = exp.indexOf("'company_unknown'");
    expect(unknownAt).toBeGreaterThan(0);
    expect(unknownAt).toBeLessThan(exp.indexOf("_check_sensitive_doc_pin("));
    expect(exp).toMatch(/if not exists \(select 1 from public\.llc l where l\.llc_id = p_llc_id\)/);
  });
  it("the page wires both blockers and prints only ready recipients", () => {
    const src = read("src/pages/Form1099Filing.jsx");
    expect(src).toMatch(/disabled=\{!!irisBlock\}/);
    expect(src).toMatch(/disabled=\{!!companyCopyBBlock\}/);
    expect(src).toMatch(/const block = copyBBlocker\(company, r\)/);
    expect(src).toMatch(/renderCompanyCopyBPdf\(\{ company, recipients: ready, year \}\)/);
  });
  it("downloads are spaced out and the object URL is revoked later", () => {
    const src = read("src/pages/Form1099Filing.jsx");
    expect(src).toMatch(/setTimeout\(\(\) => URL\.revokeObjectURL\(url\), \d+\)/);
    expect(src).not.toMatch(/a\.click\(\);\s*URL\.revokeObjectURL/);
    expect(src).toMatch(/await sleep\(\d+\)/);
  });
});

describe("Copy B content", () => {
  const company = groupByCompany([recip()])[0];
  const c = buildCopyBContent({ company, recipient: company.recipients[0], year: 2026 });
  it("carries the payer, the masked recipient TIN and box 1", () => {
    expect(c.copyLabel).toBe("Copy B - For Recipient");
    expect(c.title).toBe("Form 1099-NEC");
    expect(c.payerLines).toEqual(["Example Care LLC", "100 Main St, Suite 2", "Sampletown, CA 95000", "(555) 010-0000"]);
    expect(c.payerTin).toBe("12-3456789");
    expect(c.recipientTin).toBe("XXX-XX-4321");
    expect(c.recipientLines).toEqual(["Pat Example", "1 Elm Rd", "Sampletown, CA 95001"]);
    expect(c.amount).toBe("2500.00");
    expect(c.boxLabel).toMatch(/Nonemployee compensation/);
  });
  it("says it is not the official Copy A", () => {
    expect(c.disclaimer).toMatch(/not the official IRS Copy A/);
    expect(JSON.stringify(c)).not.toMatch(/Copy A - For Internal Revenue Service/);
  });
  it("MISC rent prints the rents box", () => {
    const misc = groupByCompany([recip({ form_type: "misc_rent" })])[0];
    expect(buildCopyBContent({ company: misc, recipient: misc.recipients[0], year: 2026 }).boxLabel).toBe("Box 1 - Rents");
  });
  it("renders one page per recipient", () => {
    expect(renderCopyBPdf({ company, recipient: company.recipients[0], year: 2026 }).getNumberOfPages()).toBe(1);
    const two = groupByCompany([recip({ vendor_id: "v1" }), recip({ vendor_id: "v2" })])[0];
    expect(renderCompanyCopyBPdf({ company: two, recipients: two.recipients, year: 2026 }).getNumberOfPages()).toBe(2);
  });
});

describe("/form-1099-filing access = /form-1099-report, no wider", () => {
  const path = "/form-1099-filing";
  it.each([
    "app_manager", "executive_director", "office_manager", "accounting_manager", "compliance_manager",
    "resident_services_coordinator", "home_director", "caregiver", "it_department", "placement_agent", "home_overseer",
  ])("%s gets the same answer as on /form-1099-report", (role) => {
    expect(canAccess(role, "user", path, [], [])).toBe(canAccess(role, "user", "/form-1099-report", [], []));
  });
  it("a Payroll tab grant behaves the same", () => {
    expect(canAccess("accounting_manager", "user", path, [], ["Payroll"]))
      .toBe(canAccess("accounting_manager", "user", "/form-1099-report", [], ["Payroll"]));
  });
  it("the page is wrapped in PayrollAccessGuard and writes nothing", () => {
    const src = read("src/pages/Form1099Filing.jsx");
    expect(src).toMatch(/<PayrollAccessGuard>\s*<Form1099FilingContent \/>\s*<\/PayrollAccessGuard>/);
    expect(src).not.toMatch(/\.(insert|update|delete|upsert)\(/);
  });
});

describe("migration safety properties", () => {
  it("both functions are SECURITY DEFINER with pg_temp last and no PUBLIC / anon", () => {
    expect(MIGRATION).toMatch(/create or replace function public\.form_1099_filing_rows\(p_tax_year int\)/i);
    expect(MIGRATION).toMatch(/create or replace function public\.form_1099_iris_export\(\s*p_pin\s+text,\s*p_tax_year\s+int,\s*p_llc_id\s+text\s*\)/i);
    expect((MIGRATION.match(/^security definer$/gim) || []).length).toBe(2);
    expect((MIGRATION.match(/^set search_path = public, pg_temp$/gim) || []).length).toBe(2);
    expect(MIGRATION).toMatch(/revoke all on function public\.form_1099_filing_rows\(int\) from public, anon/i);
    expect(MIGRATION).toMatch(/revoke all on function public\.form_1099_iris_export\(text, int, text\) from public, anon/i);
  });
  it("the read is finance-gated and never returns a full TIN", () => {
    const rows = MIGRATION.split(/create or replace function public\.form_1099_iris_export/i)[0];
    expect(rows).toMatch(/has_finance_access\(\)/);
    expect(rows).not.toMatch(/pgp_sym_decrypt/);
  });
  it("the export needs finance + SSN gate + payout seat + PIN and logs every number", () => {
    const exp = MIGRATION.split(/create or replace function public\.form_1099_iris_export/i)[1];
    expect(exp).toMatch(/has_finance_access\(\) and public\._can_access_ssn\(\) and public\.can_run_payout\(\)/);
    expect(exp).toMatch(/_can_access_ssn\(\)/);
    expect(exp).toMatch(/_check_sensitive_doc_pin\(/);
    expect(exp).toMatch(/insert into public\.ssn_access_log/i);
    expect(exp).toMatch(/'iris_1099_export'/);
  });
  it("creates no table, view or policy", () => {
    expect(MIGRATION).not.toMatch(/create (table|view|policy)/i);
  });
});
