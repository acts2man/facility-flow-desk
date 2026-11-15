import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The lead card is the ONLY place lead.source is edited. The assessment
// pre-screen shows it read-only and must have no code path that writes
// lead.source, source_other, using_agent or any agent-fee field.

const read = (p) => readFileSync(join(process.cwd(), p), "utf8");
const stripComments = (s) => s
  .replace(/\/\*[\s\S]*?\*\//g, "")          // block comments
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "") // JSX comments
  .replace(/(^|[^:])\/\/.*$/gm, "$1");        // line comments

const SRC = read("src/components/assessment/PreScreen.jsx");
const CODE = stripComments(SRC);

// The only Lead.update in the file, and the payload it sends.
const updates = [...CODE.matchAll(/entities\.Lead\s*\??\.\s*(update|create|upsert|bulkCreate|delete)\s*\(([^)]*)\)/g)];
const leadUpdateBody = (() => {
  const i = CODE.indexOf("const leadUpdate = {");
  return CODE.slice(i, CODE.indexOf("};", i));
})();
const assignedLater = [...CODE.matchAll(/leadUpdate\.(\w+)\s*=/g)].map((m) => m[1]);
const literalKeys = [...leadUpdateBody.matchAll(/^\s{8}(\w+):/gm)].map((m) => m[1]);

const ALLOWED_KEYS = new Set([
  "first_name", "last_name", "date_of_birth", "gender",
  "insurance_provider", "insurance_id", "medi_cal_cin", "medi_cal_case_number",
  "income_monthly", "income_source",
  "screening_result", "pre_assessment_completed_at", "last_activity_at",
  "status", "recheck_due_date",
]);
const FORBIDDEN = ["source", "source_other", "using_agent", "agent_payment_type", "agent_payment_amount",
  "assigned_agent", "payer_alias_id", "secondary_payer_alias_id", "payer_not_known", "payer_notes"];

describe("pre-screen never writes the lead card's fields", () => {
  it("has exactly one write to the lead table, and it sends leadUpdate", () => {
    expect(updates.map((m) => m[1])).toEqual(["update"]);
    expect(updates[0][2].replace(/\s/g, "")).toBe("lead.id,leadUpdate");
  });

  it("leadUpdate carries only allowed keys, and none of the lead card's", () => {
    const keys = [...literalKeys, ...assignedLater];
    expect(keys.length).toBeGreaterThan(10);
    for (const k of keys) expect(ALLOWED_KEYS.has(k), `unexpected key ${k}`).toBe(true);
    for (const k of FORBIDDEN) expect(keys).not.toContain(k);
  });

  it("nothing in the file mentions the source-write or agent-fee columns", () => {
    expect(CODE).not.toMatch(/\bsource_other\b/);
    expect(CODE).not.toMatch(/\busing_agent\b/);
    expect(CODE).not.toMatch(/\bagent_payment_(type|amount)\b/);
    expect(CODE).not.toMatch(/\bassigned_agent\b/);
    // `source:` as a property (income_source: is a different, income field).
    expect(CODE).not.toMatch(/(^|[^\w])source\s*:/m);
    expect(CODE).not.toMatch(/identity\.source\b|["']source["']/);
  });

  it("no editable Source control is left (no source options, no source Select)", () => {
    expect(CODE).not.toMatch(/SOURCE_OPTIONS/);
    expect(CODE).not.toMatch(/setIdV\(\s*["']source["']\s*\)/);
  });

  it("never writes through any other lead-writing path (generic entities, rpc, raw table)", () => {
    expect(CODE).not.toMatch(/\.from\(\s*["']lead["']\s*\)/);
    expect(CODE).not.toMatch(/\.rpc\(/);
  });

  it("shows the lead's current source read-only, using the lead card's label function", () => {
    expect(SRC).toMatch(/import \{ sourceLabel \} from "@\/lib\/leadCardFields"/);
    expect(CODE).toMatch(/sourceLabel\(lead\)/);
    expect(SRC).toContain("Not set - set it on the lead card");
    expect(SRC).toContain("Change on lead card");
    expect(CODE).toMatch(/to=\{`\/leads\/\$\{lead\.id\}`\}/);
  });
});

describe("other screens read the lead's source, never a second copy", () => {
  it("the mobile lead page no longer falls back to pre_assessment.referral_source", () => {
    const code = stripComments(read("src/pages/MobileLeadDetail.jsx"));
    expect(code).not.toMatch(/referral_source/);
    expect(code).toContain("Set source");
  });
});
