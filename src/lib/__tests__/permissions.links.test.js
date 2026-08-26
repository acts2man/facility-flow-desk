import { describe, it, expect } from "vitest";
import { canAccess, ROLE_PERMISSIONS } from "@/lib/permissions";
import {
  isLinkAdmin,
  LINK_ROLE_OPTIONS,
  groupLinksByCategory,
  normalizeUrl,
  isSafeHttpUrl,
  UNCATEGORIZED,
} from "@/lib/externalLinks";
import { ALL_NAV_ITEMS, buildNavGroups } from "@/lib/navConfig";

// /links is deliberately open at the ROUTE layer — exactly like /tasks,
// /support and /team-hub. The real gating is RLS on external_link, which only
// returns the rows whose allowed_roles include the caller's functional role.
// A route gate here would be the wrong layer: every seat has SOME links.

const EVERY_ROLE = [
  "caregiver",
  "care_home_staff",
  "home_admin",
  "home_director",
  "executive_director",
  "office_manager",
  "compliance_manager",
  "accounting_manager",
  "resident_services_coordinator",
  "placement_agent",
  "app_manager",
  "it_department",
];

describe("canAccess('/links') — open to every authenticated role", () => {
  it("grants /links to every functional role, including the restricted ones", () => {
    for (const role of EVERY_ROLE) {
      expect(canAccess(role, "user", "/links"), role).toBe(true);
    }
  });

  it("grants /links to a user with no functional role at all", () => {
    expect(canAccess(null, "user", "/links")).toBe(true);
    expect(canAccess(null, "admin", "/links")).toBe(true);
  });

  it("matches the grant that /tasks, /support and /team-hub already carry", () => {
    for (const role of EVERY_ROLE) {
      expect(canAccess(role, "user", "/links")).toBe(canAccess(role, "user", "/tasks"));
    }
  });

  it("does not accidentally widen a neighbouring path", () => {
    expect(canAccess("caregiver", "user", "/linked-accounts")).toBe(false);
  });
});

describe("Links nav entry", () => {
  it("is an ungrouped top-level item, like Team Hub / Help & Support / Tasks", () => {
    const item = ALL_NAV_ITEMS.find((i) => i.path === "/links");
    expect(item).toBeTruthy();
    expect(item.group).toBe(null);
    expect(item.label).toBe("Links");
  });

  it("renders in the sidebar for every role, it_department's restricted nav included", () => {
    for (const role of EVERY_ROLE) {
      const paths = buildNavGroups(role, "user").flatMap((g) => g.items.map((i) => i.path));
      expect(paths, role).toContain("/links");
    }
  });
});

describe("isLinkAdmin — who may add / edit / deactivate links", () => {
  // MUST stay in lockstep with _can_manage_external_link() in
  // supabase/migrations/20260826120000_external_link_role_gated.sql.
  it("INCLUDES executive_director and app_manager only", () => {
    expect(isLinkAdmin("executive_director")).toBe(true);
    expect(isLinkAdmin("app_manager")).toBe(true);
  });

  it("EXCLUDES every other role, office_manager and it_department included", () => {
    for (const role of EVERY_ROLE.filter(
      (r) => r !== "executive_director" && r !== "app_manager",
    )) {
      expect(isLinkAdmin(role), role).toBe(false);
    }
    expect(isLinkAdmin(null)).toBe(false);
    expect(isLinkAdmin(undefined)).toBe(false);
  });
});

describe("LINK_ROLE_OPTIONS — the editor's multi-select", () => {
  it("offers exactly the canonical ROLE_PERMISSIONS keys", () => {
    expect(LINK_ROLE_OPTIONS.map((o) => o.value)).toEqual(Object.keys(ROLE_PERMISSIONS));
  });

  it("labels them with roleDisplayName, not the raw role string", () => {
    const byValue = Object.fromEntries(LINK_ROLE_OPTIONS.map((o) => [o.value, o.label]));
    expect(byValue.accounting_manager).toBe("Accountant");
    expect(byValue.compliance_manager).toBe("Team Lead");
    expect(byValue.it_department).toBe("IT Department");
    expect(byValue.home_admin).toBe("Home Admin");
  });
});

describe("groupLinksByCategory", () => {
  const links = [
    { id: "3", title: "Zebra", category: "Scheduling" },
    { id: "1", title: "Apple", category: "Scheduling" },
    { id: "2", title: "Budget", category: "Finance" },
    { id: "4", title: "Loose", category: "" },
    { id: "5", title: "Also loose" },
  ];

  it("groups by category A→Z with the uncategorized bucket last", () => {
    expect(groupLinksByCategory(links).map((s) => s.category)).toEqual([
      "Finance",
      "Scheduling",
      UNCATEGORIZED,
    ]);
  });

  it("sorts links by title inside a section", () => {
    const scheduling = groupLinksByCategory(links).find((s) => s.category === "Scheduling");
    expect(scheduling.links.map((l) => l.title)).toEqual(["Apple", "Zebra"]);
  });

  it("folds a blank category and a missing category into one bucket", () => {
    const loose = groupLinksByCategory(links).find((s) => s.category === UNCATEGORIZED);
    expect(loose.links.map((l) => l.id).sort()).toEqual(["4", "5"]);
  });

  it("handles no links at all", () => {
    expect(groupLinksByCategory([])).toEqual([]);
    expect(groupLinksByCategory(null)).toEqual([]);
  });
});

describe("URL handling", () => {
  it("adds https:// to a bare host and leaves a full URL alone", () => {
    expect(normalizeUrl("docs.google.com/spreadsheets/d/abc")).toBe(
      "https://docs.google.com/spreadsheets/d/abc",
    );
    expect(normalizeUrl("  https://example.com/x  ")).toBe("https://example.com/x");
    expect(normalizeUrl("http://example.com")).toBe("http://example.com");
    expect(normalizeUrl("")).toBe("");
  });

  it("accepts only http(s) — a javascript: URL never becomes an href", () => {
    expect(isSafeHttpUrl("https://docs.google.com/x")).toBe(true);
    expect(isSafeHttpUrl("docs.google.com/x")).toBe(true);
    expect(isSafeHttpUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeHttpUrl("data:text/html,<script>")).toBe(false);
    expect(isSafeHttpUrl("")).toBe(false);
  });
});
