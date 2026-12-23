import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  canSubmitMoveInCorrection,
  draftDatesAfterMoveInCorrection,
  explainMoveInCorrectionError,
  MOVE_IN_RPC,
  PROFILE_EDIT_MOVE_IN_NOTE,
} from "@/lib/moveInCorrection";

const root = path.resolve(__dirname, "../../..");
const migration = fs.readFileSync(
  path.join(root, "supabase/migrations/20261216050500_correct_move_in_before_activation.sql"),
  "utf8",
);
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");

describe("move-in correction rules", () => {
  it("submits only a real, changed date", () => {
    expect(canSubmitMoveInCorrection("2026-11-19", "2026-11-20")).toBe(true);
    expect(canSubmitMoveInCorrection("2026-11-20", "2026-11-20")).toBe(false);
    expect(canSubmitMoveInCorrection("", "2026-11-20")).toBe(false);
    expect(canSubmitMoveInCorrection("11/19/2026", "2026-11-20")).toBe(false);
    expect(canSubmitMoveInCorrection(null, "2026-11-20")).toBe(false);
  });

  it("allows re-syncing a drifted resident date to the assignment date", () => {
    // Nov 2026 case: resident 11/19, assignment 11/20.
    expect(canSubmitMoveInCorrection("2026-11-20", "2026-11-20", "2026-11-19")).toBe(true);
    expect(canSubmitMoveInCorrection("2026-11-20", "2026-11-20", "2026-11-20")).toBe(false);
    expect(canSubmitMoveInCorrection("2026-11-20", "2026-11-20", null)).toBe(true);
  });

  it("moves only draft dates that were seeded from the old move-in", () => {
    const draft = { billing_start_date: "2026-11-20", resident_portion_billing_start_date: "2026-11-20" };
    expect(draftDatesAfterMoveInCorrection(draft, "2026-11-20", "2026-11-19")).toEqual({
      billing_start_date: "2026-11-19", resident_portion_billing_start_date: "2026-11-19",
    });
    expect(draftDatesAfterMoveInCorrection({ billing_start_date: "2026-12-01" }, "2026-11-20", "2026-11-19")).toEqual({});
    expect(draftDatesAfterMoveInCorrection(null, "a", "b")).toEqual({});
  });

  it("explains failures in plain words", () => {
    expect(explainMoveInCorrectionError({ code: "42501", message: "x" })).toMatch(/do not have access/);
    expect(explainMoveInCorrectionError(new Error("Billing is already set up"))).toBe("Billing is already set up");
    expect(explainMoveInCorrectionError(null)).toMatch(/could not be changed/);
  });

  it("the profile note says the assignment is not changed", () => {
    expect(PROFILE_EDIT_MOVE_IN_NOTE).toMatch(/resident record only/);
  });
});

describe("migration safety properties", () => {
  it("names the function the client calls", () => {
    expect(migration).toContain(`function public.${MOVE_IN_RPC}(`);
  });
  it("is a definer function with pg_temp last and no anon / PUBLIC grant", () => {
    expect(migration).toMatch(/security definer\s+set search_path = public, pg_temp/);
    expect(migration).toMatch(/from public;/);
    expect(migration).toMatch(/from anon;/);
  });
  it("is gated on the billing write gate and defaults to a dry run", () => {
    expect(migration).toContain("public.can_write_billing_data()");
    expect(migration).toMatch(/p_dry_run\s+boolean default true/);
  });
  it("refuses once billing exists and for more than one assignment", () => {
    expect(migration).toMatch(/from public\.billing_profile where resident_id = p_resident_id/);
    expect(migration).toMatch(/from public\.accounting_invoice where resident_id = p_resident_id/);
    expect(migration).toMatch(/v_asg_count <> 1/);
  });
  it("writes no billing table", () => {
    expect(migration).not.toMatch(/update public\.(billing_profile|accounting_invoice)/);
    expect(migration).not.toMatch(/insert into public\.(billing_profile|accounting_invoice)/);
  });
  it("moves both dates together", () => {
    expect(migration).toMatch(/update public\.assignment set start_date = p_new_date/);
    expect(migration).toMatch(/update public\.resident set move_in_date = p_new_date/);
  });
});

describe("screens", () => {
  it("the wizard renders the correction control and passes the real resident id", () => {
    const steps = read("src/components/activation/ActivationSteps.jsx");
    expect(steps).toContain("<MoveInDateCorrection");
    expect(steps).toContain("residentId={effectiveResidentId || resident?.id}");
    expect(steps).toContain("draftDatesAfterMoveInCorrection(draft, oldDate, newDate)");
    expect(read("src/pages/ActivationWizard.jsx")).toContain("effectiveResidentId={effectiveResidentId}");
  });
  it("the only RPC call site is the api file", () => {
    const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
    const hits = walk(path.join(root, "src"))
      .filter((f) => /\.(js|jsx)$/.test(f) && !f.includes("__tests__"))
      .filter((f) => fs.readFileSync(f, "utf8").includes("MOVE_IN_RPC") || fs.readFileSync(f, "utf8").includes(`"${MOVE_IN_RPC}"`))
      .map((f) => path.relative(root, f)).sort();
    expect(hits).toEqual(["src/lib/moveInCorrection.js", "src/lib/moveInCorrectionApi.js"]);
  });
});
