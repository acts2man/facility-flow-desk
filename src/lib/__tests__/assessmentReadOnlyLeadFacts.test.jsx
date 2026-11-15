// Assessment forms show lead-card facts read-only (owner rule, 2026-11-15):
// a lead-card fact is edited ONLY on the lead card. Same approach as
// preScreenReadOnlySource.test.js: read the real source, strip comments, and pin
// what the save code can and cannot send; plus render the read-only blocks.
import { describe, it, expect } from "vitest";
import React from "react";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { StaticRouter } from "react-router-dom/server";
import {
  SourceReadOnly, PayerReadOnly, PlacementReadOnly, OutsideCompanyReadOnly,
} from "@/components/assessment/LeadFactsReadOnly";
import {
  IN_PERSON_PARKED_KEYS, PRE_ASSESSMENT_PARKED_KEYS, omitKeys,
  leadPayerText, leadPayerIsPrivatePay, outsideCompanyInfo, previouslyEnteredDollars,
} from "@/lib/assessmentLeadFacts";

const read = (p) => readFileSync(join(process.cwd(), p), "utf8");
const stripComments = (s) => s
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/\{\s*\/\*[\s\S]*?\*\/\s*\}/g, "")
  .replace(/(^|[^:])\/\/.*$/gm, "$1");

const IN_PERSON = read("src/components/assessment/InPersonAssessmentForm.jsx");
const PRE = read("src/components/assessment/PreAssessmentForm.jsx");
const IN_CODE = stripComments(IN_PERSON);
const PRE_CODE = stripComments(PRE);

const ALIASES = [
  { id: "pa-1", alias: "Private Pay (Full)" },
  { id: "pa-2", alias: "MasterCare Recuperative" },
];
const LEAD = {
  id: "lead-123", source: "All About Seniors", assigned_agent: "Mike Her",
  payer_alias_id: "pa-2", payer_not_known: false,
  using_agent: true, agent_payment_type: "other", agent_payment_amount: 1500,
};
const html = (node) => renderToStaticMarkup(<StaticRouter location="/">{node}</StaticRouter>);

describe("full assessment: removed / hidden keys never reach the save payload", () => {
  it("the payload is built from the form with every parked key removed", () => {
    expect(IN_CODE).toMatch(/const payload = omitKeys\(data, IN_PERSON_PARKED_KEYS\)/);
    // Nothing else spreads the whole form into a write.
    expect(IN_CODE).not.toMatch(/const payload = \{\s*\.\.\.data\s*\}/);
  });

  it("the parked key list is exactly the four columns", () => {
    expect([...IN_PERSON_PARKED_KEYS].sort()).toEqual([
      "internal_placement_member", "outside_placement_agent",
      "outside_placement_agent_phone", "placement_rate_agreed",
    ]);
  });

  it("an existing row with old values keeps its other data and sends none of the parked keys", () => {
    const existing = {
      id: "ipa-1", recommendation: "Yes", payer_type_confirmed: "PrivatePay",
      internal_placement_member: "Old Person", outside_placement_agent: "Old Agent",
      outside_placement_agent_phone: "555-0100", placement_rate_agreed: "4999",
    };
    const payload = omitKeys({ ...existing }, IN_PERSON_PARKED_KEYS);
    for (const k of IN_PERSON_PARKED_KEYS) expect(Object.keys(payload)).not.toContain(k);
    expect(payload.recommendation).toBe("Yes");
    expect(payload.payer_type_confirmed).toBe("PrivatePay");
    expect(existing.placement_rate_agreed).toBe("4999"); // input not mutated
  });

  it("no input, form default, tab field list or N/A binding mentions a parked key", () => {
    // The only place the keys may appear is the import of IN_PERSON_PARKED_KEYS
    // (its name is not a key) and the read of the saved rate for display.
    for (const k of ["internal_placement_member", "outside_placement_agent", "outside_placement_agent_phone"]) {
      expect(IN_CODE).not.toContain(k);
    }
    const uses = [...IN_CODE.matchAll(/placement_rate_agreed/g)];
    expect(uses.length).toBe(2); // existing?.placement_rate_agreed ... existing.placement_rate_agreed (display only)
    expect(IN_CODE).toMatch(/previouslyEnteredDollars\(existing\?\.placement_rate_agreed\)/);
    expect(IN_CODE).not.toMatch(/field:\s*"placement_rate_agreed"/);
    expect(IN_CODE).not.toMatch(/form\.placement_rate_agreed/);
  });

  it("'Payer type confirmed' is still the one editable payer field", () => {
    expect(IN_CODE).toMatch(/label:\s*"Payer type confirmed",\s*field:\s*"payer_type_confirmed"/);
    expect(IN_CODE).toMatch(/"payer_type_confirmed"/);
  });

  it("the only Lead write is the stage advance; it never touches the payer or source", () => {
    const writes = [...IN_CODE.matchAll(/entities\.Lead\s*\??\.\s*(update|create|upsert|bulkCreate|delete)\s*\(([^)]*)\)/g)];
    expect(writes.length).toBe(1);
    expect(writes[0][2].replace(/\s/g, "")).toBe('leadId,{status:"decision",last_activity_at:now}');
    expect(IN_CODE).not.toMatch(/payer_alias_id/);
    expect(IN_CODE).not.toMatch(/\.rpc\(/);
  });

  it("shows the read-only Placement and primary-payer blocks with the lead-card link", () => {
    expect(IN_CODE).toMatch(/<PlacementReadOnly lead=\{lead\} leadId=\{leadId\}/);
    expect(IN_CODE).toMatch(/<PayerReadOnly lead=\{lead\} payerAliases=\{payerAliases\} leadId=\{leadId\}/);
    expect(IN_CODE).toContain('title="Placement"');
  });
});

describe("pre-assessment: removed / hidden keys never reach the save payload", () => {
  it("the payload is built from the form with every parked key removed", () => {
    expect(PRE_CODE).toMatch(/const payload = omitKeys\(data, PRE_ASSESSMENT_PARKED_KEYS\)/);
    expect(PRE_CODE).not.toMatch(/const payload = \{\s*\.\.\.data\s*\}/);
  });

  it("the parked key list is exactly the three columns", () => {
    expect([...PRE_ASSESSMENT_PARKED_KEYS].sort()).toEqual(["payer_type", "placement_fee_expected", "referral_source"]);
  });

  it("an existing row with old values keeps its other data and sends none of the parked keys", () => {
    const existing = {
      id: "pre-1", primary_diagnosis: "Dx", monthly_budget: 3000,
      referral_source: "Other", payer_type: "PrivatePay", placement_fee_expected: false,
    };
    const payload = omitKeys({ ...existing }, PRE_ASSESSMENT_PARKED_KEYS);
    for (const k of PRE_ASSESSMENT_PARKED_KEYS) expect(Object.keys(payload)).not.toContain(k);
    expect(payload.primary_diagnosis).toBe("Dx");
    expect(payload.monthly_budget).toBe(3000);
  });

  it("no editable control, form default or write mentions referral_source or placement_fee_expected", () => {
    expect(PRE_CODE).not.toMatch(/referral_source/);
    expect(PRE_CODE).not.toMatch(/placement_fee_expected/);
    expect(PRE_CODE).not.toMatch(/fs\(\s*["']payer_type["']\s*\)/);
    expect(PRE_CODE).not.toMatch(/f[sb]?\(\s*["']referral_source["']\s*\)/);
    // payer_type is read only to decide whether to show the private-pay budget.
    expect(PRE_CODE).not.toMatch(/payer_type:\s*""/);
    expect(PRE_CODE).not.toMatch(/payload\.payer_type/);
  });

  it("a saved monthly budget is no longer nulled on save", () => {
    expect(PRE_CODE).not.toMatch(/monthly_budget\s*=\s*null;\s*\n\s*if \(payload\.monthly_budget === ""/);
    expect(PRE_CODE).not.toMatch(/payload\.payer_type !== "PrivatePay"/);
  });

  it("never writes the lead", () => {
    expect(PRE_CODE).not.toMatch(/entities\.Lead\s*\??\.\s*(update|create|upsert|bulkCreate|delete)/);
    expect(PRE_CODE).not.toMatch(/\.rpc\(/);
  });

  it("shows source, payer and (if used) the outside company read-only", () => {
    expect(PRE_CODE).toMatch(/<SourceReadOnly lead=\{lead\} leadId=\{leadId\}/);
    expect(PRE_CODE).toMatch(/<PayerReadOnly lead=\{lead\} payerAliases=\{payerAliases\} leadId=\{leadId\}/);
    expect(PRE_CODE).toMatch(/lead\?\.using_agent && \(\s*<div[^>]*>\s*<OutsideCompanyReadOnly lead=\{lead\} \/>/);
  });
});

describe("read-only blocks render the lead's values", () => {
  it("source block shows the source label and links to /leads/:id", () => {
    const out = html(<SourceReadOnly lead={LEAD} leadId={LEAD.id} />);
    expect(out).toContain("All About Seniors");
    expect(out).toContain("Change on lead card");
    expect(out).toContain('href="/leads/lead-123"');
    expect(out).not.toContain("target=");
  });

  it("source block prompts when the lead has none", () => {
    expect(html(<SourceReadOnly lead={{ id: "x" }} leadId="x" />)).toContain("Not set - set it on the lead card");
  });

  it("payer block shows the primary payer's name and the link", () => {
    const out = html(<PayerReadOnly lead={LEAD} payerAliases={ALIASES} leadId={LEAD.id} />);
    expect(out).toContain("MasterCare Recuperative");
    expect(out).toContain('href="/leads/lead-123"');
  });

  it('payer block shows "Not known yet" when the lead says so', () => {
    const lead = { id: "x", payer_not_known: true, payer_alias_id: null };
    expect(html(<PayerReadOnly lead={lead} payerAliases={ALIASES} leadId="x" />)).toContain("Not known yet");
  });

  it("placement block shows advisor, source, outside company and fee, with the link", () => {
    const out = html(<PlacementReadOnly lead={LEAD} leadId={LEAD.id} />);
    expect(out).toContain("Mike Her");
    expect(out).toContain("All About Seniors");
    expect(out).toContain("Outside company");
    expect(out).toContain("Specific amount");
    expect(out).toContain("$1,500.00");
    expect(out).toContain('href="/leads/lead-123"');
  });

  it('placement block says "Not set" with no advisor, and hides the outside company when none is used', () => {
    const lead = { id: "y", source: "Self", using_agent: false };
    const out = html(<PlacementReadOnly lead={lead} leadId="y" />);
    expect(out).toContain("Not set");
    expect(out).toContain("Self-generated");
    expect(out).not.toContain("Outside company");
    expect(out).not.toContain("Fee");
  });

  it('"as per agreement" fee reads as the lead card words it', () => {
    const lead = { ...LEAD, agent_payment_type: "per_contract", agent_payment_amount: null };
    expect(html(<OutsideCompanyReadOnly lead={lead} />)).toContain("As per agreement (we need to ask)");
  });

  it("outside company block renders nothing when the lead does not use one", () => {
    expect(html(<OutsideCompanyReadOnly lead={{ using_agent: false }} />)).toBe("");
  });
});

describe("helpers", () => {
  it("leadPayerText / private-pay detection", () => {
    expect(leadPayerText(LEAD, ALIASES)).toBe("MasterCare Recuperative");
    expect(leadPayerText({ payer_alias_id: "zzz" }, ALIASES)).toBeNull();
    expect(leadPayerIsPrivatePay({ payer_alias_id: "pa-1" }, ALIASES)).toBe(true);
    expect(leadPayerIsPrivatePay(LEAD, ALIASES)).toBe(false);
    expect(leadPayerIsPrivatePay({ payer_not_known: true }, ALIASES)).toBe(false);
  });

  it("outsideCompanyInfo is null unless the lead uses an outside company", () => {
    expect(outsideCompanyInfo({ using_agent: false, source: "Self" })).toBeNull();
    expect(outsideCompanyInfo(LEAD)).toEqual({ company: "All About Seniors", fee: "Specific amount · $1,500.00" });
  });

  it("a saved agreed rate is shown as 'Previously entered', blank is not", () => {
    expect(previouslyEnteredDollars("4999")).toBe("Previously entered: $4,999");
    expect(previouslyEnteredDollars("")).toBeNull();
    expect(previouslyEnteredDollars(null)).toBeNull();
    expect(previouslyEnteredDollars("n/a")).toBe("Previously entered: $n/a");
  });
});
