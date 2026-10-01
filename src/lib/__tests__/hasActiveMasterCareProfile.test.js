import { describe, it, expect } from "vitest";
import { hasActiveMasterCareProfile } from "@/lib/payerCanonical";

const ALIASES = [
  { id: "a-lt", alias: "MasterCare Long-Term", canonical: "mastercare_long_term" },
  { id: "a-rc", alias: "MasterCare Recuperative", canonical: "mastercare_recuperative" },
  { id: "a-pp", alias: "Private Pay", canonical: "private_pay_full_private_pay" },
];

describe("hasActiveMasterCareProfile", () => {
  it("true for an active MasterCare Long-Term profile", () => {
    expect(hasActiveMasterCareProfile([{ status: "active", payer_alias_id: "a-lt" }], ALIASES)).toBe(true);
  });

  it("true for an active MasterCare Recuperative profile that is not primary", () => {
    const profiles = [
      { status: "active", is_primary: true, payer_alias_id: "a-pp" },
      { status: "active", is_primary: false, payer_alias_id: "a-rc" },
    ];
    expect(hasActiveMasterCareProfile(profiles, ALIASES)).toBe(true);
  });

  it("false when the only MasterCare profile is inactive or ended", () => {
    const profiles = [
      { status: "ended", payer_alias_id: "a-lt" },
      { status: "inactive", payer_alias_id: "a-rc" },
      { status: "active", payer_alias_id: "a-pp" },
    ];
    expect(hasActiveMasterCareProfile(profiles, ALIASES)).toBe(false);
  });

  it("false for a non-MasterCare payer", () => {
    expect(hasActiveMasterCareProfile([{ status: "active", payer_alias_id: "a-pp" }], ALIASES)).toBe(false);
  });

  it("falls back to payer_name only when the alias cannot be resolved", () => {
    expect(hasActiveMasterCareProfile([{ status: "active", payer_name: "MasterCare Long-Term" }], [])).toBe(true);
    expect(hasActiveMasterCareProfile([{ status: "active", payer_name: "Kaiser" }], [])).toBe(false);
    // A resolved non-MasterCare alias wins over a misleading payer_name.
    expect(hasActiveMasterCareProfile([{ status: "active", payer_alias_id: "a-pp", payer_name: "MasterCare" }], ALIASES)).toBe(false);
  });

  it("false for empty / missing input", () => {
    expect(hasActiveMasterCareProfile([], ALIASES)).toBe(false);
    expect(hasActiveMasterCareProfile(undefined, ALIASES)).toBe(false);
  });
});
