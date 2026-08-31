import { describe, it, expect } from "vitest";
import { displayRoleFor, roleDisplayName, ROLE_LABELS, ROLE_PERMISSIONS } from "@/lib/permissions";

// `display_role_label` is a DISPLAY-ONLY, per-user relabel of a functional role.
// It changes the visible text for ONE user and nothing else: no permission, no
// gate, no stored role value. These tests pin both halves of that contract —
// the override wins when present, and the normal label is untouched when it
// isn't — plus the guarantee that a raw snake_case role can never reach the UI.

describe("displayRoleFor — per-user display label override", () => {
  it("uses the override verbatim when one is set", () => {
    expect(displayRoleFor("executive_director", "Director of Operations"))
      .toBe("Director of Operations");
  });

  it("falls back to the role label when the override is null/undefined/blank", () => {
    for (const empty of [null, undefined, "", "   ", "\t\n"]) {
      expect(displayRoleFor("executive_director", empty)).toBe("Executive Director");
    }
  });

  it("trims a padded override", () => {
    expect(displayRoleFor("caregiver", "  Care Partner  ")).toBe("Care Partner");
  });

  it("ignores a non-string override rather than rendering it", () => {
    for (const bad of [0, 1, true, {}, []]) {
      expect(displayRoleFor("caregiver", bad)).toBe("Caregiver");
    }
  });

  it("never returns a raw snake_case role — even for an unmapped role", () => {
    const label = displayRoleFor("some_brand_new_role", null);
    expect(label).toBe("Some Brand New Role");
    expect(label).not.toContain("_");
  });

  it("returns '' for no role and no override (callers render nothing)", () => {
    expect(displayRoleFor(null, null)).toBe("");
    expect(displayRoleFor(undefined, undefined)).toBe("");
    expect(displayRoleFor("", "")).toBe("");
  });

  it("shows the override even when the role itself is missing", () => {
    expect(displayRoleFor(null, "Team Lead")).toBe("Team Lead");
  });

  it("with no override it is exactly roleDisplayName for every known role", () => {
    for (const role of Object.keys(ROLE_PERMISSIONS)) {
      expect(displayRoleFor(role, null)).toBe(roleDisplayName(role));
    }
  });

  it("does not disturb the existing global ROLE_LABELS relabels", () => {
    // These are org-wide display relabels, not per-user ones. An override
    // replaces them for one user; absent an override they must still apply.
    expect(displayRoleFor("accounting_manager", null)).toBe(ROLE_LABELS.accounting_manager);
    expect(displayRoleFor("compliance_manager", null)).toBe(ROLE_LABELS.compliance_manager);
    expect(displayRoleFor("accounting_manager", "Controller")).toBe("Controller");
  });

  it("is display-only: the canonical role strings are untouched", () => {
    // The override must never leak into the permission vocabulary — the keys
    // every gate reads stay exactly as they were.
    expect(ROLE_PERMISSIONS.accounting_manager).toBeDefined();
    expect(ROLE_PERMISSIONS.executive_director).toBeDefined();
    displayRoleFor("executive_director", "Anything At All");
    expect(ROLE_PERMISSIONS.executive_director).toBeDefined();
  });
});
