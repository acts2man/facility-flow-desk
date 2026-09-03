import { describe, it, expect } from "vitest";
import {
  AUTH_END_LABEL,
  AUTH_SBA_START_LABEL,
  AUTH_START_LABEL,
  authorizationPolicy,
  requiresAuthorizationDates,
  validateAuthorizationDates,
} from "../authorizationPolicy";

const alias = (canonical, extra = {}) => ({ canonical, alias: canonical, ...extra });

describe("authorizationPolicy — field visibility by payer canonical", () => {
  it("hides both dates for payers with no authorization concept", () => {
    for (const c of ["private_pay", "private_pay_full_private_pay", "charity_subsidy"]) {
      const p = authorizationPolicy(alias(c));
      expect(p.showStart, c).toBe(false);
      expect(p.showEnd, c).toBe(false);
      expect(p.showReference, c).toBe(false);
      expect(requiresAuthorizationDates(alias(c)), c).toBe(false);
    }
  });

  it("MasterCare Long-Term shows an SBA start date and NO end date", () => {
    const p = authorizationPolicy(alias("mastercare_long_term"));
    expect(p.showStart).toBe(true);
    expect(p.showEnd).toBe(false);
    expect(p.startLabel).toBe(AUTH_SBA_START_LABEL);
    expect(p.note).toMatch(/no expiration/i);
  });

  it("MasterCare Recuperative keeps BOTH dates required (90-day stop date)", () => {
    const p = authorizationPolicy(alias("mastercare_recuperative"));
    expect(p.showStart).toBe(true);
    expect(p.showEnd).toBe(true);
    expect(p.startRequired).toBe(true);
    expect(p.endRequired).toBe(true);
    expect(p.startLabel).toBe(AUTH_START_LABEL);
    expect(p.endLabel).toBe(AUTH_END_LABEL);
    expect(p.note).toMatch(/recuperative stop date/i);
  });

  it("windowed payers require both dates", () => {
    for (const c of ["ils", "asc", "calaim", "alta", "kaiser", "sutter"]) {
      const p = authorizationPolicy(alias(c));
      expect(p.showStart, c).toBe(true);
      expect(p.showEnd, c).toBe(true);
      expect(p.startRequired, c).toBe(true);
      expect(p.endRequired, c).toBe(true);
      expect(requiresAuthorizationDates(alias(c)), c).toBe(true);
    }
  });

  it("an unmapped canonical follows the alias's own authorization_required flag", () => {
    const off = authorizationPolicy(alias("some_new_payer", { authorization_required: false }));
    expect(off.showStart).toBe(true);
    expect(off.showEnd).toBe(true);
    expect(off.startRequired).toBe(false);
    expect(off.endRequired).toBe(false);

    const on = authorizationPolicy(alias("some_new_payer", { authorization_required: true }));
    expect(on.startRequired).toBe(true);
    expect(on.endRequired).toBe(true);
  });

  it("MasterCare Long-Term's start date follows the alias flag, never the SBA end date", () => {
    const flagged = authorizationPolicy(
      alias("mastercare_long_term", { authorization_required: true }),
    );
    expect(flagged.startRequired).toBe(true);
    expect(flagged.endRequired).toBe(false);
    expect(flagged.showEnd).toBe(false);
  });

  it("no alias at all still shows the fields, requiring nothing", () => {
    const p = authorizationPolicy(null);
    expect(p.showStart).toBe(true);
    expect(p.showEnd).toBe(true);
    expect(p.startRequired).toBe(false);
  });
});

describe("validateAuthorizationDates", () => {
  const ils = authorizationPolicy(alias("ils"));

  it("blocks a windowed payer with no dates", () => {
    const errors = validateAuthorizationDates({}, ils);
    expect(errors.authorization_start_date).toMatch(/required/i);
    expect(errors.authorization_exp_date).toMatch(/required/i);
  });

  it("passes a complete, ordered window", () => {
    const errors = validateAuthorizationDates(
      { authorization_start_date: "2026-01-01", authorization_exp_date: "2026-06-30" },
      ils,
    );
    expect(errors).toEqual({});
  });

  it("rejects an end date on or before the start date", () => {
    for (const end of ["2026-01-01", "2025-12-31"]) {
      const errors = validateAuthorizationDates(
        { authorization_start_date: "2026-01-01", authorization_exp_date: end },
        ils,
      );
      expect(errors.authorization_exp_date, end).toMatch(/after the start date/i);
    }
  });

  it("checks ordering even where the dates are optional", () => {
    const optional = authorizationPolicy(alias("some_new_payer"));
    const errors = validateAuthorizationDates(
      { authorization_start_date: "2026-05-01", authorization_exp_date: "2026-04-01" },
      optional,
    );
    expect(errors.authorization_exp_date).toMatch(/after the start date/i);
  });

  it("never asks MasterCare Long-Term for an end date", () => {
    const mclt = authorizationPolicy(alias("mastercare_long_term"));
    const errors = validateAuthorizationDates(
      { authorization_start_date: "2026-01-01", authorization_exp_date: "" },
      mclt,
    );
    expect(errors.authorization_exp_date).toBeUndefined();
  });

  it("asks for nothing at all from a private-pay profile", () => {
    const pp = authorizationPolicy(alias("private_pay_full_private_pay"));
    expect(validateAuthorizationDates({}, pp)).toEqual({});
  });
});
