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
  leadPayerText, leadPayerIsPrivatePay, outsideCompanyInfo, previouslyEntered,
  buildInPersonPayload, inPersonFormFromRow, formIsDirty, mayLeaveForLeadCard, UNSAVED_LEAVE_PROMPT,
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

describe("full assessment: parked keys never reach the save payload; the agreed rate does", () => {
  it("the payload is built by buildInPersonPayload(data), never by spreading the form", () => {
    expect(IN_CODE).toMatch(/const payload = buildInPersonPayload\(data\)/);
    expect(IN_CODE).not.toMatch(/const payload = \{\s*\.\.\.data\s*\}/);
  });

  it("the parked key list is exactly the three placement-person columns (the rate is NOT parked)", () => {
    expect([...IN_PERSON_PARKED_KEYS].sort()).toEqual([
      "internal_placement_member", "outside_placement_agent", "outside_placement_agent_phone",
    ]);
    expect(IN_PERSON_PARKED_KEYS).not.toContain("placement_rate_agreed");
  });

  it("an existing row with old values: the three parked keys are omitted, the rate and everything else are sent", () => {
    const existing = {
      id: "ipa-1", recommendation: "Yes", payer_type_confirmed: "PrivatePay", fall_history: "No",
      internal_placement_member: "Old Person", outside_placement_agent: "Old Agent",
      outside_placement_agent_phone: "555-0100", placement_rate_agreed: "4999",
    };
    const payload = buildInPersonPayload({ ...existing });
    for (const k of IN_PERSON_PARKED_KEYS) expect(Object.keys(payload)).not.toContain(k);
    expect(payload.placement_rate_agreed).toBe("4999");
    expect(payload.recommendation).toBe("Yes");
    expect(payload.payer_type_confirmed).toBe("PrivatePay");
    expect(payload.fall_history).toBe(false);
    expect(existing.internal_placement_member).toBe("Old Person"); // input not mutated
  });

  it("a rate typed in the field is saved, and reloads into the field", () => {
    // The form's defaults, as the real emptyForm declares them (checked below).
    const defaults = { recommendation: "", fall_history: "", payer_type_confirmed: "", placement_rate_agreed: "" };
    // 1. open a new assessment, type a rate
    const typed = { ...inPersonFormFromRow(undefined, defaults), placement_rate_agreed: "5200" };
    // 2. Save: the payload carries it
    const payload = buildInPersonPayload(typed);
    expect(payload.placement_rate_agreed).toBe("5200");
    // 3. the database row after the save (an update merges the payload over the row)
    const row = { id: "ipa-2", resident_id: "lead-1", ...payload };
    // 4. reopen: the field shows the saved rate
    expect(inPersonFormFromRow(row, defaults).placement_rate_agreed).toBe("5200");
    // 5. edit it and save again: the new value is what is sent
    const edited = { ...inPersonFormFromRow(row, defaults), placement_rate_agreed: "5400" };
    expect(buildInPersonPayload(edited).placement_rate_agreed).toBe("5400");
    // 6. saving without touching it re-sends the saved value unchanged
    expect(buildInPersonPayload(inPersonFormFromRow(row, defaults)).placement_rate_agreed).toBe("5200");
  });

  it("the rate is a real editable number input in Authorization & payer, labelled 'Agreed monthly rate ($)'", () => {
    expect(IN_CODE).toMatch(/Plain\(\{\s*label:\s*reqCtx\.prohibited \? "Proposed monthly rate \(\$\) \*" : "Agreed monthly rate \(\$\)",\s*field:\s*"placement_rate_agreed",\s*type:\s*"number"\s*\}\)/);
    expect(IN_CODE).not.toContain("Agreed placement rate");
    expect(IN_CODE).not.toMatch(/Previously entered: \$/);
    // in the form defaults and the Sign-off tab field list (tab check + progress %)
    expect(IN_CODE).toMatch(/placement_rate_agreed: "",/);
    const signoff = IN_CODE.match(/\["recommendation",[^\]]*\]/)[0];
    expect(signoff).toContain('"placement_rate_agreed"');
  });

  it("no input, form default or tab field list mentions the three parked keys", () => {
    for (const k of ["internal_placement_member", "outside_placement_agent", "outside_placement_agent_phone"]) {
      const inForm = IN_CODE.match(new RegExp(`\\b${k}\\b`, "g")) || [];
      // only the read of the saved row for "Previously entered" (existing?.<key>)
      expect(inForm.length).toBe(1);
      expect(IN_CODE).toContain(`existing?.${k}`);
      expect(IN_CODE).not.toMatch(new RegExp(`field:\\s*"${k}"`));
      expect(IN_CODE).not.toMatch(new RegExp(`${k}:\\s*""`));
      expect(IN_CODE).not.toMatch(new RegExp(`"${k}"`));
    }
  });

  it("saved values of the three parked keys show read-only as 'Previously entered'", () => {
    expect(previouslyEntered("Jane Doe", "Internal placement member")).toBe("Previously entered: Internal placement member - Jane Doe");
    expect(previouslyEntered("", "Outside placement agent")).toBeNull();
    expect(previouslyEntered(null, "Outside placement agent")).toBeNull();
    expect(previouslyEntered("  ", "Outside placement agent phone")).toBeNull();
    expect(IN_CODE).toMatch(/previouslyEntered\(value, label\)/);
  });

  it("'Payer type confirmed' is still the one editable payer field", () => {
    expect(IN_CODE).toMatch(/label:\s*"Payer type confirmed",\s*field:\s*"payer_type_confirmed"/);
    expect(IN_CODE).toMatch(/"payer_type_confirmed"/);
  });

  it("the only Lead write is the stage advance; it never touches the payer or source", () => {
    const writes = [...IN_CODE.matchAll(/entities\.Lead\s*\??\.\s*(update|create|upsert|bulkCreate|delete)\s*\(([^)]*)\)/g)];
    expect(writes.length).toBe(1);
    expect(writes[0][2].replace(/\s/g, "")).toBe('leadId,leadPatch');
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

  it("previouslyEntered without a label", () => {
    expect(previouslyEntered("4999")).toBe("Previously entered: 4999");
  });
});

describe("'Change on lead card' asks before discarding unsaved changes", () => {
  it("formIsDirty: same = clean, any typed change = dirty, null vs blank = clean", () => {
    const base = { a: "", b: false, c: "x", d: null };
    expect(formIsDirty({ ...base }, base)).toBe(false);
    expect(formIsDirty({ ...base, d: "" }, base)).toBe(false);
    expect(formIsDirty({ ...base, a: "5200" }, base)).toBe(true);
    expect(formIsDirty({ ...base, b: true }, base)).toBe(true);
    expect(formIsDirty({ ...base, extra: "new" }, base)).toBe(true);
  });

  it("nothing changed: leaves without asking", () => {
    let asked = 0;
    expect(mayLeaveForLeadCard(false, () => { asked += 1; return false; })).toBe(true);
    expect(asked).toBe(0);
  });

  it("changed: asks the exact question; Leave = go, Cancel = stay", () => {
    const seen = [];
    expect(mayLeaveForLeadCard(true, (m) => { seen.push(m); return true; })).toBe(true);
    expect(mayLeaveForLeadCard(true, (m) => { seen.push(m); return false; })).toBe(false);
    expect(seen).toEqual([UNSAVED_LEAVE_PROMPT, UNSAVED_LEAVE_PROMPT]);
    expect(UNSAVED_LEAVE_PROMPT).toBe("You have unsaved changes. Leave without saving?");
  });

  it("both forms route every 'Change on lead card' link through the guard, and compare against a loaded baseline", () => {
    for (const code of [IN_CODE, PRE_CODE]) {
      expect(code).toMatch(/mayLeaveForLeadCard\(formIsDirty\(form, baseline\), \(msg\) => window\.confirm\(msg\)\)/);
      expect(code).toMatch(/setBaseline\(initial\)/);
      expect(code).not.toMatch(/onNavigate=\{\(\) => onOpenChange\(false\)\}/);
      expect(code).not.toMatch(/onNavigate=\{closeForm\}/);
      expect((code.match(/onNavigate=\{leaveForLeadCard\}/g) || []).length).toBeGreaterThan(0);
    }
  });

  it("the link cancels navigation when the handler returns false", () => {
    const src = stripComments(read("src/components/assessment/LeadFactsReadOnly.jsx"));
    expect(src).toMatch(/onNavigate\(e\) === false\) e\.preventDefault\(\)/);
  });
});
