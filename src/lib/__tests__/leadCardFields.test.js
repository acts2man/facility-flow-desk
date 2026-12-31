import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  LEAD_SOURCE_OPTIONS, SOURCE_OTHER, isLegacySource, sourceLabel,
  transitionOptions, isAllowedTransition,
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

const TRANSITION_MIGRATION = readFileSync(
  join(process.cwd(), "supabase/migrations/20270103233500_lead_transition_any_payer_mc_lt_existing.sql"),
  "utf8",
);

describe("transition: any payer to any other payer", () => {
  const aliases = [
    { alias: "Charity (Subsidy)", active: true },
    { alias: "Private Pay (Full)", active: true },
    { alias: "Old payer", active: false },
    { alias: "Private Pay (Full)", active: true },
  ];

  it("offers every active payer alias plus the values already saved, once each, sorted", () => {
    expect(transitionOptions(aliases, ["Kaiser", null, ""])).toEqual(["Charity (Subsidy)", "Kaiser", "Private Pay (Full)"]);
    expect(transitionOptions([], [])).toEqual([]);
  });

  it("allows any two different, filled-in ends", () => {
    expect(isAllowedTransition("Charity (Subsidy)", "Private Pay (Full)")).toBe(true);
    expect(isAllowedTransition("Kaiser", "Kaiser")).toBe(false);
    expect(isAllowedTransition("Kaiser", null)).toBe(false);
    expect(isAllowedTransition(" ", "Kaiser")).toBe(false);
  });

  it("clears both ends when transition is unchecked", () => {
    const out = buildLeadPayload({ ...base, is_transition: false, transition_from: "Kaiser", transition_to: "ILS" });
    expect(out).toMatchObject({ is_transition: false, transition_from: null, transition_to: null });
  });

  it("blocks save on an incomplete or same-to-same transition", () => {
    expect(leadCardError({ ...base, is_transition: true, transition_from: "Kaiser", transition_to: "" })).toMatch(/transition/i);
    expect(leadCardError({ ...base, is_transition: true, transition_from: "Kaiser", transition_to: "Kaiser" })).toMatch(/transition/i);
    expect(leadCardError({ ...base, is_transition: true, transition_from: "Sutter", transition_to: "ILS" })).toBeNull();
  });

  it("the migration's lead_transition_check has the same rule (no fixed pair list)", () => {
    const block = TRANSITION_MIGRATION.slice(TRANSITION_MIGRATION.indexOf("add constraint lead_transition_check"));
    expect(block).toMatch(/nullif\(btrim\(transition_from\), ''\) is not null/);
    expect(block).toMatch(/btrim\(transition_from\) <> btrim\(transition_to\)/);
    expect(block).not.toMatch(/'Kaiser'/);
    expect(TRANSITION_MIGRATION).toMatch(/^set local lock_timeout = '3s';/m);
  });
});

describe("source options", () => {
  it("offers exactly the twelve options, in order (no fee first, then outside companies)", () => {
    expect(LEAD_SOURCE_OPTIONS.map((o) => o.label)).toEqual([
      "MasterCare", "Self-generated", "Call / Walk-in",
      "Pearl's Placements", "All About Seniors", "My Heart for Seniors (Judith)",
      "A Senior Connection (ASC)", "A Voice for Seniors",
      "APFM (A Place For Mom)", "Caring.com", "Care First", "Other",
    ]);
  });

  it("treats saved values the form no longer offers as legacy", () => {
    for (const v of ["referral", "agency", "website", "Family", "Caseworker"]) expect(isLegacySource(v)).toBe(true);
    for (const v of ["walk_in", "Self", "APFM", "Caring.com"]) expect(isLegacySource(v)).toBe(false);
    for (const o of LEAD_SOURCE_OPTIONS) expect(isLegacySource(o.value)).toBe(false);
    expect(isLegacySource("")).toBe(false);
    expect(isLegacySource(null)).toBe(false);
  });

  it("saves a legacy source back unchanged", () => {
    expect(buildLeadPayload({ ...base, source: "referral" }).source).toBe("referral");
  });

  it("labels sources for read-only display", () => {
    expect(sourceLabel({ source: "walk_in" })).toBe("Call / Walk-in");
    expect(sourceLabel({ source: "Self" })).toBe("Self-generated");
    expect(sourceLabel({ source: "APFM" })).toBe("APFM (A Place For Mom)");
    expect(sourceLabel({ source: "referral" })).toBe("(legacy) referral");
    expect(sourceLabel({ source: "other", source_other: "Church" })).toBe("Other: Church");
    expect(sourceLabel({ source: "Pearl's Placements" })).toBe("Pearl's Placements");
    expect(sourceLabel({ source: null })).toBeNull();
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
    expect(agentUseLabel({ using_agent: true, agent_payment_type: "per_contract" })).toBe("Yes · as per agreement (we need to ask)");
    expect(agentUseLabel({ using_agent: true, agent_payment_type: "other", agent_payment_amount: 1250 })).toBe("Yes · specific amount · $1,250.00");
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
