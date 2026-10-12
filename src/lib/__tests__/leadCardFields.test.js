import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  LEAD_SOURCE_OPTIONS, SOURCE_OTHER, isLegacySource, sourceLabel,
  TRANSITION_PAIRS, TRANSITION_FROM_OPTIONS, transitionToOptions, isAllowedTransition,
  AGENT_PAYMENT_TYPES, cleanPayload, buildLeadPayload, leadCardError,
  facilityLabel, agentUseLabel, transitionLabel,
} from "@/lib/leadCardFields";

const MIGRATION = readFileSync(
  join(process.cwd(), "supabase/migrations/20261012014135_lead_card_groundwork.sql"),
  "utf8",
);

const base = {
  first_name: "Ada", last_name: "Lovelace", source: "MasterCare", source_other: "",
  is_transition: false, transition_from: "", transition_to: "",
  using_agent: false, agent_payment_type: "", agent_payment_amount: "",
};

describe("payload cleaning", () => {
  it("turns blank and whitespace-only strings into null", () => {
    expect(cleanPayload({ a: "", b: "  ", c: "x", d: 0, e: false })).toEqual({
      a: null, b: null, c: "x", d: 0, e: false,
    });
  });

  it("buildLeadPayload nulls blank strings on new fields too", () => {
    const out = buildLeadPayload({ ...base, payer_notes: "", target_facility_id: "", secondary_payer_alias_id: "" });
    expect(out.payer_notes).toBeNull();
    expect(out.target_facility_id).toBeNull();
    expect(out.secondary_payer_alias_id).toBeNull();
  });

  it("drops source_other unless source is 'other'", () => {
    expect(buildLeadPayload({ ...base, source: "MasterCare", source_other: "stale" }).source_other).toBeNull();
    expect(buildLeadPayload({ ...base, source: SOURCE_OTHER, source_other: "Church" }).source_other).toBe("Church");
  });
});

describe("transition pairs", () => {
  it("lists exactly the four allowed pairs", () => {
    expect(TRANSITION_PAIRS).toEqual([
      ["Kaiser", "ILS"], ["Kaiser", "MasterCare"], ["Sutter", "MasterCare"], ["Kaiser", "Private Pay"],
    ]);
    expect(TRANSITION_FROM_OPTIONS).toEqual(["Kaiser", "Sutter"]);
    expect(transitionToOptions("Kaiser")).toEqual(["ILS", "MasterCare", "Private Pay"]);
    expect(transitionToOptions("Sutter")).toEqual(["MasterCare"]);
    expect(transitionToOptions("")).toEqual([]);
  });

  it("refuses pairs not on the list", () => {
    expect(isAllowedTransition("Sutter", "ILS")).toBe(false);
    expect(isAllowedTransition("Kaiser", null)).toBe(false);
    expect(isAllowedTransition("Kaiser", "ILS")).toBe(true);
  });

  it("clears both ends when transition is unchecked", () => {
    const out = buildLeadPayload({ ...base, is_transition: false, transition_from: "Kaiser", transition_to: "ILS" });
    expect(out).toMatchObject({ is_transition: false, transition_from: null, transition_to: null });
  });

  it("blocks save on an incomplete or disallowed transition", () => {
    expect(leadCardError({ ...base, is_transition: true, transition_from: "Kaiser", transition_to: "" })).toMatch(/transition/i);
    expect(leadCardError({ ...base, is_transition: true, transition_from: "Sutter", transition_to: "ILS" })).toMatch(/transition/i);
    expect(leadCardError({ ...base, is_transition: true, transition_from: "Kaiser", transition_to: "ILS" })).toBeNull();
  });

  it("matches the migration's lead_transition_check list", () => {
    const block = MIGRATION.slice(MIGRATION.indexOf("add constraint lead_transition_check"));
    const sqlPairs = [...block.slice(0, block.indexOf(");\n")).matchAll(/\('([^']+)',\s*'([^']+)'\)/g)]
      .map((m) => [m[1], m[2]]);
    expect(sqlPairs).toEqual(TRANSITION_PAIRS);
  });
});

describe("source options", () => {
  it("offers exactly the five new options", () => {
    expect(LEAD_SOURCE_OPTIONS.map((o) => o.label)).toEqual([
      "MasterCare", "Pearl's Placements", "All About Seniors", "My Heart for Seniors (Judith)", "Other",
    ]);
  });

  it("treats saved values the form no longer offers as legacy", () => {
    for (const v of ["referral", "agency", "website", "walk_in"]) expect(isLegacySource(v)).toBe(true);
    for (const o of LEAD_SOURCE_OPTIONS) expect(isLegacySource(o.value)).toBe(false);
    expect(isLegacySource("")).toBe(false);
    expect(isLegacySource(null)).toBe(false);
  });

  it("saves a legacy source back unchanged", () => {
    expect(buildLeadPayload({ ...base, source: "referral" }).source).toBe("referral");
  });

  it("labels sources for read-only display", () => {
    expect(sourceLabel({ source: "walk_in" })).toBe("walk in");
    expect(sourceLabel({ source: "other", source_other: "Church" })).toBe("Other: Church");
    expect(sourceLabel({ source: "Pearl's Placements" })).toBe("Pearl's Placements");
    expect(sourceLabel({ source: null })).toBeNull();
  });

  it("every offered value is allowed by the migration's lead_source_check, which keeps the legacy values", () => {
    const block = MIGRATION.slice(MIGRATION.indexOf("add constraint lead_source_check"));
    const body = block.slice(0, block.indexOf(");\n"));
    const sqlValues = [...body.matchAll(/'((?:[^']|'')+)'/g)].map((m) => m[1].replace(/''/g, "'"));
    for (const o of LEAD_SOURCE_OPTIONS) expect(sqlValues).toContain(o.value);
    for (const legacy of ["referral", "website", "agency", "walk_in", "APFM", "Caring.com", "Caseworker", "Family", "Self", "other"]) {
      expect(sqlValues).toContain(legacy);
    }
  });
});

describe("agent fields", () => {
  it("are cleared when using_agent is unchecked", () => {
    const out = buildLeadPayload({ ...base, using_agent: false, agent_payment_type: "other", agent_payment_amount: "250" });
    expect(out).toMatchObject({ using_agent: false, agent_payment_type: null, agent_payment_amount: null });
  });

  it("keep the amount only for type 'other', as a number", () => {
    expect(buildLeadPayload({ ...base, using_agent: true, agent_payment_type: "other", agent_payment_amount: "250.5" }).agent_payment_amount).toBe(250.5);
    expect(buildLeadPayload({ ...base, using_agent: true, agent_payment_type: "per_contract", agent_payment_amount: "250" }).agent_payment_amount).toBeNull();
    expect(buildLeadPayload({ ...base, using_agent: true, agent_payment_type: "other", agent_payment_amount: "" }).agent_payment_amount).toBeNull();
  });

  it("block a negative amount", () => {
    expect(leadCardError({ ...base, using_agent: true, agent_payment_type: "other", agent_payment_amount: "-1" })).toMatch(/0 or more/);
    expect(leadCardError({ ...base, using_agent: true, agent_payment_type: "other", agent_payment_amount: "0" })).toBeNull();
  });

  it("payment types match the migration's CHECK", () => {
    expect(AGENT_PAYMENT_TYPES.map((t) => t.value)).toEqual(["per_contract", "other"]);
    expect(MIGRATION).toMatch(/agent_payment_type in \('per_contract', 'other'\)/);
  });

  it("every agent_payment_* column carries a groundwork comment", () => {
    for (const col of ["using_agent", "agent_payment_type", "agent_payment_amount"]) {
      const re = new RegExp(`comment on column public\\.lead\\.${col} is\\s*'[^;]*INTENTIONAL GROUNDWORK`);
      expect(MIGRATION).toMatch(re);
    }
  });

  it("labels agent use read-only", () => {
    expect(agentUseLabel({ using_agent: false })).toBe("No");
    expect(agentUseLabel({ using_agent: true, agent_payment_type: "per_contract" })).toBe("Yes · paid per contract");
    expect(agentUseLabel({ using_agent: true, agent_payment_type: "other", agent_payment_amount: 1250 })).toBe("Yes · other · $1,250.00");
  });
});

describe("display helpers", () => {
  it("facility label carries the #NN prefix in the UI", () => {
    expect(facilityLabel({ home_number: "23", name: "Oak" })).toBe("#23 Oak");
    expect(facilityLabel({ name: "Oak" })).toBe("Oak");
    expect(facilityLabel(undefined)).toBe("");
  });

  it("transition label", () => {
    expect(transitionLabel({ is_transition: false })).toBeNull();
    expect(transitionLabel({ is_transition: true, transition_from: "Kaiser", transition_to: "ILS" })).toBe("Kaiser → ILS");
  });
});

describe("migration shape", () => {
  it("adds no trigger, function, policy or grant", () => {
    const code = MIGRATION.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");
    expect(code).not.toMatch(/create\s+(or\s+replace\s+)?(trigger|function|policy|view)/i);
    expect(code).not.toMatch(/\b(grant|revoke)\b/i);
    expect(code).not.toMatch(/alter\s+policy|row\s+level\s+security/i);
  });
});
