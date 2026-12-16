import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import {
  LEAD_SOURCE_OPTIONS, LEGACY_SOURCE_VALUES, SOURCE_OTHER, SENIOR_ADVISORS, ADVISOR_OTHER,
  NO_FEE_SOURCES, OUTSIDE_COMPANY_SOURCES, AGENT_PAYMENT_TYPES,
  sourceIsOutsideCompany, sourceIsNoFee, sourceFeePatch, isLegacySource, sourceLabel,
  leadIntakeError, buildLeadPayload, leadMissingSource, leadMissingPayer,
  withPayerNotKnownIfSupported, isListedAdvisor,
} from "@/lib/leadCardFields";

const MIG_NAME = "20261115230000_lead_intake_required.sql";
const MIGRATION = readFileSync(join(process.cwd(), "supabase/migrations", MIG_NAME), "utf8");
const CODE = MIGRATION.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

// The source lists live in the NEWEST migration that redefines each object
// (20261115230000 first, later migrations add sources).
const MIG_DIR = join(process.cwd(), "supabase/migrations");
const newestWith = (needle) => {
  const names = readdirSync(MIG_DIR).filter((n) => n.endsWith(".sql")).sort();
  for (let i = names.length - 1; i >= 0; i--) {
    const code = readFileSync(join(MIG_DIR, names[i]), "utf8")
      .split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    if (code.includes(needle)) return code;
  }
  throw new Error(`no migration defines ${needle}`);
};
const SRC_CHECK_CODE = newestWith("add constraint lead_source_check");
const INTAKE_CODE = newestWith("function public.lead_intake_required(");

const sqlList = (text) => [...text.matchAll(/'((?:[^']|'')+)'/g)].map((m) => m[1].replace(/''/g, "'"));
const arrayAfter = (re) => {
  const m = INTAKE_CODE.match(re);
  if (!m) throw new Error(`pattern not found: ${re}`);
  return sqlList(m[1]);
};

describe("source list and the database constraint (drift)", () => {
  it("lead_source_check allows exactly the offered values plus the legacy ones", () => {
    const block = SRC_CHECK_CODE.slice(SRC_CHECK_CODE.indexOf("add constraint lead_source_check"));
    const body = block.slice(0, block.indexOf("])"));
    const sqlValues = sqlList(body);
    const expected = [...LEAD_SOURCE_OPTIONS.map((o) => o.value), ...LEGACY_SOURCE_VALUES];
    expect([...sqlValues].sort()).toEqual([...expected].sort());
  });

  it("the INSERT trigger's no-fee and outside-company lists equal the form's", () => {
    const noFee = arrayAfter(/v_no_fee\s+constant text\[\]\s*:=\s*array\[([^\]]*)\]/);
    const outside = arrayAfter(/v_outside\s+constant text\[\]\s*:=\s*array\[([^\]]*)\]/);
    expect([...noFee].sort()).toEqual([...NO_FEE_SOURCES].sort());
    expect([...outside].sort()).toEqual([...OUTSIDE_COMPANY_SOURCES].sort());
  });

  it("every offered source is in exactly one group, and legacy values are in neither", () => {
    for (const o of LEAD_SOURCE_OPTIONS) {
      expect(sourceIsNoFee(o.value) !== sourceIsOutsideCompany(o.value)).toBe(true);
    }
    for (const v of LEGACY_SOURCE_VALUES) {
      expect(sourceIsNoFee(v) || sourceIsOutsideCompany(v)).toBe(false);
      expect(isLegacySource(v)).toBe(true);
    }
  });

  it("order and grouping are exactly what was specified", () => {
    expect(LEAD_SOURCE_OPTIONS.map((o) => [o.value, o.group])).toEqual([
      ["MasterCare", "no_fee"], ["Self", "no_fee"], ["walk_in", "no_fee"],
      ["Pearl's Placements", "outside_company"], ["All About Seniors", "outside_company"],
      ["My Heart for Seniors (Judith)", "outside_company"],
      ["A Senior Connection (ASC)", "outside_company"], ["A Voice for Seniors", "outside_company"],
      ["APFM", "outside_company"],
      ["Caring.com", "outside_company"], ["Care First", "outside_company"], [SOURCE_OTHER, "outside_company"],
    ]);
  });

  it("'Care First', 'A Senior Connection (ASC)' and 'A Voice for Seniors' are the only values added since the groundwork", () => {
    const existing = ["referral", "website", "agency", "walk_in", "APFM", "Caring.com", "Caseworker", "Family",
      "Self", "other", "MasterCare", "Pearl's Placements", "All About Seniors", "My Heart for Seniors (Judith)"];
    const added = LEAD_SOURCE_OPTIONS.map((o) => o.value).filter((v) => !existing.includes(v));
    expect(added).toEqual(["A Senior Connection (ASC)", "A Voice for Seniors", "Care First"]);
  });

  it("fee choice maps to the existing agent_payment_type values", () => {
    expect(AGENT_PAYMENT_TYPES.map((t) => [t.value, t.label])).toEqual([
      ["per_contract", "As per agreement (we need to ask)"],
      ["other", "Specific amount"],
    ]);
  });
});

describe("outside-company vs no-fee behaviour", () => {
  it("an outside-company source sets using_agent and asks for a fee", () => {
    for (const v of OUTSIDE_COMPANY_SOURCES) {
      expect(sourceFeePatch(v)).toEqual({ using_agent: true, agent_payment_type: "", agent_payment_amount: "" });
    }
  });
  it("a no-fee source clears the fee fields", () => {
    for (const v of NO_FEE_SOURCES) {
      expect(sourceFeePatch(v)).toEqual({ using_agent: false, agent_payment_type: "", agent_payment_amount: "" });
    }
  });
  it("a legacy value changes nothing", () => {
    expect(sourceFeePatch("referral")).toEqual({});
  });
  it("switching from an outside company to a no-fee source leaves no fee in the saved payload", () => {
    const form = {
      first_name: "A", last_name: "B", source: "MasterCare", payer_not_known: true,
      ...sourceFeePatch("MasterCare"),
    };
    expect(buildLeadPayload(form)).toMatchObject({
      using_agent: false, agent_payment_type: null, agent_payment_amount: null,
    });
  });
  it("a Specific amount is saved as type 'other' with a number; As per agreement drops any amount", () => {
    const base = { first_name: "A", last_name: "B", source: "APFM", payer_not_known: true, using_agent: true };
    expect(buildLeadPayload({ ...base, agent_payment_type: "other", agent_payment_amount: "250" }))
      .toMatchObject({ using_agent: true, agent_payment_type: "other", agent_payment_amount: 250 });
    expect(buildLeadPayload({ ...base, agent_payment_type: "per_contract", agent_payment_amount: "250" }))
      .toMatchObject({ using_agent: true, agent_payment_type: "per_contract", agent_payment_amount: null });
  });
});

describe("required Source and Primary Payer (form side)", () => {
  const ok = { source: "MasterCare", payer_alias_id: "p1", payer_not_known: false };
  it("a new lead without a Source is refused", () => {
    expect(leadIntakeError({ ...ok, source: "" }, true)).toMatch(/Source/);
  });
  it("a new lead without a payer and without 'Not known yet' is refused", () => {
    expect(leadIntakeError({ ...ok, payer_alias_id: "" }, true)).toMatch(/Primary Payer/);
  });
  it("'Not known yet' satisfies the payer rule", () => {
    expect(leadIntakeError({ ...ok, payer_alias_id: "", payer_not_known: true }, true)).toBeNull();
  });
  it("a legacy Source cannot be chosen on a new lead", () => {
    expect(leadIntakeError({ ...ok, source: "referral" }, true)).toMatch(/from the list/);
  });
  it("'Other' needs its typed name", () => {
    expect(leadIntakeError({ ...ok, source: "other", source_other: "" }, true)).toMatch(/name/);
    expect(leadIntakeError({ ...ok, source: "other", source_other: "Church" }, true)).toBeNull();
  });
  it("a Specific amount needs the amount", () => {
    const f = { ...ok, source: "APFM", using_agent: true, agent_payment_type: "other", agent_payment_amount: "" };
    expect(leadIntakeError(f, true)).toMatch(/amount/);
    expect(leadIntakeError({ ...f, agent_payment_amount: "100" }, true)).toBeNull();
  });
  it("an EXISTING lead is never forced to set Source or payer to be saved", () => {
    expect(leadIntakeError({ source: "", payer_alias_id: "", payer_not_known: false }, false)).toBeNull();
    expect(leadIntakeError({ source: "referral", payer_alias_id: "", payer_not_known: false }, false)).toBeNull();
  });
  it("a chosen payer and 'Not known yet' never travel together", () => {
    expect(buildLeadPayload({ first_name: "A", last_name: "B", payer_alias_id: "p1", payer_not_known: true }).payer_not_known).toBe(false);
    expect(buildLeadPayload({ first_name: "A", last_name: "B", payer_alias_id: "", payer_not_known: true })).toMatchObject({ payer_alias_id: null, payer_not_known: true });
  });
});

describe("prompts for older leads and the migration not being live", () => {
  it("flags a lead with no source, and one with neither payer nor 'Not known yet'", () => {
    expect(leadMissingSource({ source: null })).toBe(true);
    expect(leadMissingSource({ source: "referral" })).toBe(false);
    expect(leadMissingPayer({ payer_alias_id: null })).toBe(true);
    expect(leadMissingPayer({ payer_alias_id: null, payer_not_known: true })).toBe(false);
    expect(leadMissingPayer({ payer_alias_id: "p1" })).toBe(false);
  });
  it("payer_not_known is left out of the payload when false and the column is not there yet", () => {
    expect(withPayerNotKnownIfSupported({ a: 1, payer_not_known: false }, null)).toEqual({ a: 1 });
    expect(withPayerNotKnownIfSupported({ a: 1, payer_not_known: false }, { id: 1 })).toEqual({ a: 1 });
    expect(withPayerNotKnownIfSupported({ a: 1, payer_not_known: false }, { id: 1, payer_not_known: false })).toEqual({ a: 1, payer_not_known: false });
    expect(withPayerNotKnownIfSupported({ a: 1, payer_not_known: true }, null)).toEqual({ a: 1, payer_not_known: true });
  });
  it("a legacy lead's source and an unlisted advisor are saved back unchanged", () => {
    const form = { first_name: "A", last_name: "B", source: "referral", assigned_agent: "Miker", payer_alias_id: "", payer_not_known: false };
    expect(buildLeadPayload(form)).toMatchObject({ source: "referral", assigned_agent: "Miker" });
  });
  it("legacy values display as '(legacy) ...'", () => {
    expect(sourceLabel({ source: "agency" })).toBe("(legacy) agency");
  });
});

describe("Senior Advisor list", () => {
  it("is exactly Mike Her, Jose Aranda, Cortney Hunley, plus an Other write-in", () => {
    expect(SENIOR_ADVISORS).toEqual(["Mike Her", "Jose Aranda", "Cortney Hunley"]);
    expect(ADVISOR_OTHER).toBe("__other__");
  });
  it("older values are not on the list (so they display read-only)", () => {
    for (const v of ["Mike", "Miker", "Sonia", "Amada Senior Care (Cordis)"]) expect(isListedAdvisor(v)).toBe(false);
  });
});

describe("migration shape", () => {
  it("is later than the live ledger max seen when written (re-checked before merge)", () => {
    expect(MIG_NAME.slice(0, 14) > "20261113210000").toBe(true);
  });
  it("has no duplicate version prefix", () => {
    const dir = join(process.cwd(), "supabase/migrations");
    const same = readdirSync(dir).filter((f) => f.startsWith(MIG_NAME.slice(0, 14)));
    expect(same).toEqual([MIG_NAME]);
  });
  it("never writes or deletes an existing lead row", () => {
    expect(CODE).not.toMatch(/\bupdate\s+public\.lead\b/i);
    expect(CODE).not.toMatch(/\bdelete\s+from\b/i);
    expect(CODE).not.toMatch(/\binsert\s+into\s+public\.lead\b/i);
  });
  it("the required-fields trigger is INSERT only", () => {
    expect(CODE).toMatch(/create trigger trg_lead_intake_required\s+before insert on public\.lead/);
  });
  it("audit goes through effective_actor_uuid and never blocks the save", () => {
    expect(CODE).toMatch(/public\.effective_actor_uuid\(\)/);
    expect(CODE).toMatch(/exception when others then\s+raise warning 'lead_intake_audit failed/);
  });
  it("names no person, and stores no payout rule or move-in payment assumption", () => {
    expect(MIGRATION).not.toMatch(/Troy/i);
    expect(CODE).not.toMatch(/payout|move_in|move-in|paid_at/i);
  });
  it("asks PostgREST to reload", () => {
    expect(CODE).toMatch(/notify pgrst, 'reload schema';/);
  });
  it("adds no new table, policy or grant", () => {
    expect(CODE).not.toMatch(/create\s+table|create\s+policy|\bgrant\b/i);
  });
});
