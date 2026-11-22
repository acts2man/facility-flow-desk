// TKT-01067. The rules that decide whether the "returning resident" route is offered, and the drift checks that keep the
// client's vocabulary tied to the migration's. The database is the authority; these tests pin the parts a browser decides
// and the parts that must not disagree with the SQL.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  returningResidentMatches, canConvertReturningResident, whyNotReturningResident,
  describeReturningMatch, explainReturningError,
} from "@/lib/returningResident";

const ROOT = path.resolve(__dirname, "../../..");
const MIGRATION = fs.readFileSync(
  path.join(ROOT, "supabase/migrations/20261122054617_returning_resident_conversion.sql"), "utf8");
// The migration explains at length what it deliberately does NOT do, so any assertion about absence must read the
// STATEMENTS, not the prose — otherwise the file fails on its own documentation.
const STATEMENTS = MIGRATION.split("\n").filter((l) => !l.trim().startsWith("--")).join("\n");

const discharged = { kind: "resident", id: "r1", display_name: "Pedro Gromes", status: "discharged", strong: true, discharge_date: "2025-06-30", home_or_stage: "#7 Maple House" };
const activeRes  = { kind: "resident", id: "r2", display_name: "Aria N", status: "active", strong: true };
const weakRes    = { kind: "resident", id: "r3", display_name: "Pedro Gomez", status: "discharged", strong: false };
const openLead   = { kind: "lead", id: "l9", display_name: "Pedro Gromes", status: "lead", strong: true };

describe("which matches are a returning resident", () => {
  it("offers a strong, discharged resident", () => {
    expect(returningResidentMatches([discharged]).map((m) => m.id)).toEqual(["r1"]);
  });
  it("never offers an ACTIVE resident — that person is already placed, and re-pointing a lead would hide a real problem", () => {
    expect(returningResidentMatches([activeRes])).toEqual([]);
  });
  it("never offers a weak match", () => {
    expect(returningResidentMatches([weakRes])).toEqual([]);
  });
  it("never offers a matching open lead — a lead is not a resident record", () => {
    expect(returningResidentMatches([openLead])).toEqual([]);
  });
  it("survives rubbish input", () => {
    expect(returningResidentMatches(null)).toEqual([]);
    expect(returningResidentMatches([null, undefined, {}])).toEqual([]);
  });
});

describe("who may take the route", () => {
  // resident_services_coordinator passes both gates; a placement agent passes neither reactivation nor (per the
  // dialog's own guard) conversion; home_director may convert but may NOT reactivate.
  it("allows resident services", () => {
    expect(canConvertReturningResident("resident_services_coordinator", "user", {})).toBe(true);
  });
  it("allows an administrator", () => {
    expect(canConvertReturningResident("app_manager", "user", {})).toBe(true);
  });
  it("refuses a placement agent", () => {
    expect(canConvertReturningResident("placement_agent", "user", {})).toBe(false);
  });
  it("requires BOTH gates: a seat that may convert but not reactivate is refused, never quietly widened", () => {
    // home_director can reach the activation route (convert) but is not in canReactivateResident.
    expect(canConvertReturningResident("home_director", "user", {})).toBe(false);
  });
  it("explains the refusal in words the employee can act on", () => {
    expect(whyNotReturningResident({ matches: [discharged], functionalRole: "home_director", platformRole: "user", user: {} }))
      .toMatch(/Resident Services or an administrator/);
  });
  it("says nothing when there is nothing to offer", () => {
    expect(whyNotReturningResident({ matches: [], functionalRole: "home_director", platformRole: "user", user: {} })).toBeNull();
  });
  it("explains an already-converted lead and a lost lead", () => {
    expect(whyNotReturningResident({ matches: [discharged], lead: { converted_resident_id: "r1" } })).toMatch(/already linked/);
    expect(whyNotReturningResident({ matches: [discharged], lead: { status: "closed_lost" } })).toMatch(/closed - lost/);
  });
});

describe("what the person is shown", () => {
  it("describes the match with when and where", () => {
    expect(describeReturningMatch(discharged)).toBe("Pedro Gromes (discharged 2025-06-30 from #7 Maple House)");
  });
  it("passes the database's own sentence through rather than inventing one", () => {
    expect(explainReturningError(new Error("ERROR: That resident is not a confident match for this lead (name and date of birth must match). Check the record, or convert this lead as a new resident.")))
      .toMatch(/^That resident is not a confident match/);
  });
  it("keeps the do-not-readmit refusal verbatim", () => {
    expect(explainReturningError(new Error("DO NOT READMIT: Pedro Gromes is flagged. An administrator must handle this in the Resident Reactivation wizard; it cannot be overridden from the pipeline.")))
      .toMatch(/cannot be overridden from the pipeline/);
  });
  it("turns an authorization failure into a handover, not a code", () => {
    expect(explainReturningError(new Error("Not authorized: reactivating a returning resident requires an admin or resident services role.")))
      .toMatch(/Resident Services or an administrator/);
  });
  it("never shows an empty message", () => {
    expect(explainReturningError(null)).toMatch(/Nothing was changed/);
  });
});

// ---------------------------------------------------------------------------------------------------------------------
// The migration is the authority. These pin the properties that make this change safe, so a later edit that removes one
// fails here rather than in production.
describe("the migration's safety properties", () => {
  it("never inserts a resident — that is the whole point", () => {
    expect(STATEMENTS).not.toMatch(/insert\s+into\s+public\.resident\b/i);
  });
  it("requires a STRONG match from the existing duplicate matcher, so a lead cannot be attached to any resident", () => {
    expect(MIGRATION).toContain("find_possible_duplicate_people");
    expect(MIGRATION).toMatch(/and m\.strong/);
    expect(MIGRATION).toMatch(/not a confident match/);
  });
  it("only ever reactivates a DISCHARGED record", () => {
    expect(MIGRATION).toMatch(/v_res\.status <> 'discharged'/);
  });
  it("refuses an already-converted or lost lead", () => {
    expect(MIGRATION).toMatch(/already linked to a resident record/);
    expect(MIGRATION).toMatch(/closed - lost/);
  });
  it("gates on the reactivation predicate and raises 42501", () => {
    expect(MIGRATION).toMatch(/resident_services/);
    expect(MIGRATION).toMatch(/42501/);
  });
  it("does NOT accept a do-not-readmit override — that would be a second, wider route to clearing the flag", () => {
    expect(STATEMENTS).not.toMatch(/p_override_do_not_readmit\s+boolean/);
    expect(MIGRATION).toMatch(/DO NOT READMIT/);
    expect(MIGRATION).toMatch(/cannot be overridden from the pipeline/);
  });
  it("delegates reactivation instead of re-implementing stays, beds or billing", () => {
    expect(MIGRATION).toMatch(/public\.reactivate_resident\(/);
    expect(STATEMENTS).not.toMatch(/insert into public\.resident_stay/i);
    expect(STATEMENTS).not.toMatch(/insert into public\.billing_profile/i);
  });
  it("passes reactivate_resident only the arguments that exist in BOTH the committed migration and live", () => {
    const call = MIGRATION.slice(MIGRATION.indexOf("public.reactivate_resident("));
    const upto = call.slice(0, call.indexOf(");") + 2);
    expect(upto).toContain("p_dry_run => p_dry_run");
    expect(upto).not.toContain("p_override_do_not_readmit =>");
  });
  it("defaults the dry run to true", () => {
    expect(MIGRATION).toMatch(/p_dry_run boolean default true/);
  });
  it("revokes PUBLIC and anon, and keeps the administrator path", () => {
    expect(MIGRATION).toMatch(/revoke all on function public\.convert_lead_to_returning_resident[^;]*from public, anon;/);
    expect(MIGRATION).toMatch(/grant execute on function public\.convert_lead_to_returning_resident[^;]*to authenticated, service_role;/);
  });
  it("leaves the duplicate guard and the matcher alone", () => {
    expect(STATEMENTS).not.toMatch(/create or replace function public\.(guard_duplicate_person|find_possible_duplicate_people|reactivate_resident)\b/);
  });
  it("adds no unique index on resident_match_key: the guard's explained override must stay possible", () => {
    expect(STATEMENTS).not.toMatch(/unique[^\n]*resident_match_key/i);
  });
  it("touches no billing, payroll or bank object", () => {
    for (const t of ["accounting_invoice", "accounting_payment", "check_register", "contractor_payment", "timecard", "staff"]) {
      expect(STATEMENTS).not.toMatch(new RegExp(`(insert into|update)\\s+public\\.${t}\\b`, "i"));
    }
  });
});

describe("the browser never sends its own idea of the outcome", () => {
  const API = fs.readFileSync(path.join(ROOT, "src/lib/returningResidentApi.js"), "utf8");
  it("names only the one RPC and touches no table", () => {
    expect(API).toContain("convert_lead_to_returning_resident");
    expect(API).not.toMatch(/\.from\(/);
  });
  it("runs the dry run before every real run", () => {
    const real = API.slice(API.indexOf("export async function convertReturningResident"));
    expect(real).toContain("await previewReturningResidentConversion(input)");
  });
});
