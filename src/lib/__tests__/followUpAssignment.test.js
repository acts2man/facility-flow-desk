import { describe, it, expect } from "vitest";
import {
  SELF_ASSIGNEE,
  roleAssigneeValue,
  parseAssigneeValue,
  normalizeFunctionalRole,
  roleOptionLabel,
  distinctFunctionalRoles,
  currentUserRoleList,
  followUpAssigneeLabel,
  groupFollowUpsBySection,
} from "@/lib/followUpAssignment";

describe("parseAssigneeValue", () => {
  it("resolves the Myself sentinel to the current user id", () => {
    expect(parseAssigneeValue(SELF_ASSIGNEE, "u1")).toEqual({
      assigned_to_user_id: "u1",
      assigned_to_role: null,
    });
  });

  it("treats a bare id as a person assignment", () => {
    expect(parseAssigneeValue("user-123", "u1")).toEqual({
      assigned_to_user_id: "user-123",
      assigned_to_role: null,
    });
  });

  it("decodes a role option into a role assignment", () => {
    expect(parseAssigneeValue(roleAssigneeValue("accounting_manager"), "u1")).toEqual({
      assigned_to_user_id: null,
      assigned_to_role: "accounting_manager",
    });
  });

  it("never sets both assignee columns", () => {
    for (const v of [SELF_ASSIGNEE, "user-9", roleAssigneeValue("home_admin")]) {
      const r = parseAssigneeValue(v, "u1");
      const bothSet = r.assigned_to_user_id != null && r.assigned_to_role != null;
      expect(bothSet).toBe(false);
    }
  });
});

describe("normalizeFunctionalRole", () => {
  it("maps legacy aliases to canonical names", () => {
    expect(normalizeFunctionalRole("care_home_admin")).toBe("home_admin");
    expect(normalizeFunctionalRole("care_home_director")).toBe("home_director");
    expect(normalizeFunctionalRole("care_home_staff")).toBe("caregiver");
  });
  it("passes canonical + falsy values through unchanged", () => {
    expect(normalizeFunctionalRole("resident_services_coordinator")).toBe("resident_services_coordinator");
    expect(normalizeFunctionalRole(null)).toBe(null);
  });
});

describe("roleOptionLabel", () => {
  it("humanizes and suffixes with (role)", () => {
    expect(roleOptionLabel("resident_services_coordinator")).toBe("Resident Services Coordinator (role)");
  });
  it("uses the ROLE_LABELS override where one exists", () => {
    expect(roleOptionLabel("accounting_manager")).toBe("Accountant (role)");
  });
});

describe("distinctFunctionalRoles", () => {
  it("unions assigned_role + additional_roles, normalizes, dedupes, sorts by label", () => {
    const rows = [
      { assigned_role: "accounting_manager", additional_roles: ["home_admin"] },
      { assigned_role: "care_home_admin", additional_roles: [] }, // -> home_admin (dupe)
      { assigned_role: "resident_services_coordinator", additional_roles: ["care_home_staff"] }, // -> caregiver
      { assigned_role: null, additional_roles: null },
    ];
    // Labels: Accountant, Caregiver, Home Admin, Resident Services Coordinator
    expect(distinctFunctionalRoles(rows)).toEqual([
      "accounting_manager",
      "caregiver",
      "home_admin",
      "resident_services_coordinator",
    ]);
  });
  it("returns [] for empty / nullish input", () => {
    expect(distinctFunctionalRoles(null)).toEqual([]);
    expect(distinctFunctionalRoles([])).toEqual([]);
  });
});

describe("currentUserRoleList", () => {
  it("combines + normalizes + dedupes the held roles", () => {
    expect(currentUserRoleList("care_home_admin", ["home_admin", "accounting_manager"]))
      .toEqual(["home_admin", "accounting_manager"]);
  });
  it("handles no additional roles", () => {
    expect(currentUserRoleList("caregiver", null)).toEqual(["caregiver"]);
    expect(currentUserRoleList(null, [])).toEqual([]);
  });
});

describe("followUpAssigneeLabel", () => {
  const userMap = { u1: { full_name: "Dana Lee", email: "dana@x.com" } };
  it("shows the humanized role label for role-assigned follow-ups", () => {
    expect(followUpAssigneeLabel({ assigned_to_role: "home_director", assigned_to_user_id: null }, userMap))
      .toBe("Home Director (role)");
  });
  it("shows the user's display name for user-assigned follow-ups", () => {
    expect(followUpAssigneeLabel({ assigned_to_user_id: "u1", assigned_to_role: null }, userMap))
      .toBe("Dana Lee");
  });
  it("does not crash or blank when there is no assignee", () => {
    expect(followUpAssigneeLabel({ assigned_to_user_id: null, assigned_to_role: null }, userMap))
      .toBe("Unassigned");
    expect(followUpAssigneeLabel(null, userMap)).toBe("Unassigned");
  });
  it("falls back to Unknown for an unresolved user id", () => {
    expect(followUpAssigneeLabel({ assigned_to_user_id: "ghost", assigned_to_role: null }, userMap))
      .toBe("Unknown");
  });
});

describe("groupFollowUpsBySection", () => {
  const opts = {
    userId: "u1",
    primaryRole: "resident_services_coordinator",
    additionalRoles: ["home_director", "accounting_manager"],
  };

  it("orders sections: me → primary role → additional roles alphabetised by label", () => {
    const items = [
      { id: "a", assigned_to_user_id: "u1", assigned_to_role: null },       // me
      { id: "b", assigned_to_user_id: null, assigned_to_role: "resident_services_coordinator" }, // primary
      { id: "c", assigned_to_user_id: null, assigned_to_role: "home_director" },   // additional (Home Director)
      { id: "d", assigned_to_user_id: null, assigned_to_role: "accounting_manager" }, // additional (Accountant)
      { id: "e", assigned_to_user_id: null, assigned_to_role: "accounting_manager" },
    ];
    const sections = groupFollowUpsBySection(items, opts);
    // Accountant sorts before Home Director by label.
    expect(sections.map(s => s.key)).toEqual([
      "me",
      "role:resident_services_coordinator",
      "role:accounting_manager",
      "role:home_director",
    ]);
    expect(sections.map(s => s.label)).toEqual([
      "Assigned to me",
      "Resident Services Coordinator",
      "Accountant",
      "Home Director",
    ]);
    expect(sections.map(s => s.isBackup)).toEqual([false, false, true, true]);
    expect(sections.find(s => s.key === "role:accounting_manager").items.map(i => i.id)).toEqual(["d", "e"]);
  });

  it("omits empty sections (roles with no items, and no personal rows)", () => {
    const items = [
      { id: "b", assigned_to_user_id: null, assigned_to_role: "resident_services_coordinator" },
    ];
    const sections = groupFollowUpsBySection(items, opts);
    expect(sections.map(s => s.key)).toEqual(["role:resident_services_coordinator"]);
  });

  it("preserves input order within a section", () => {
    const items = [
      { id: "x", assigned_to_user_id: "u1", assigned_to_role: null },
      { id: "y", assigned_to_user_id: "u1", assigned_to_role: null },
    ];
    const [me] = groupFollowUpsBySection(items, opts);
    expect(me.items.map(i => i.id)).toEqual(["x", "y"]);
  });

  it("supports a getFollowUp accessor for wrapped items", () => {
    const items = [
      { f: { id: "a", assigned_to_user_id: "u1", assigned_to_role: null } },
      { f: { id: "b", assigned_to_user_id: null, assigned_to_role: "accounting_manager" } },
    ];
    const sections = groupFollowUpsBySection(items, { ...opts, getFollowUp: (r) => r.f });
    expect(sections.map(s => s.key)).toEqual(["me", "role:accounting_manager"]);
    expect(sections[0].items[0].f.id).toBe("a");
  });

  it("does not double-list a role that is both primary and additional", () => {
    const items = [
      { id: "b", assigned_to_user_id: null, assigned_to_role: "accounting_manager" },
    ];
    const sections = groupFollowUpsBySection(items, {
      userId: "u1",
      primaryRole: "accounting_manager",
      additionalRoles: ["accounting_manager"],
    });
    expect(sections.map(s => s.key)).toEqual(["role:accounting_manager"]);
    expect(sections[0].isBackup).toBe(false); // primary wins
  });

  it("a personal row is never bucketed into a role section", () => {
    const items = [{ id: "a", assigned_to_user_id: "u1", assigned_to_role: null }];
    const sections = groupFollowUpsBySection(items, opts);
    expect(sections).toHaveLength(1);
    expect(sections[0].key).toBe("me");
  });

  it("returns [] for empty input", () => {
    expect(groupFollowUpsBySection([], opts)).toEqual([]);
    expect(groupFollowUpsBySection(null, opts)).toEqual([]);
  });
});
