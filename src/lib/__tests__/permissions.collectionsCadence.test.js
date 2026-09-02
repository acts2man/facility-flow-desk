import { describe, it, expect } from "vitest";
import {
  canAccess,
  canReadCollectionsCadence,
  canWriteCollectionsCadence,
  COLLECTIONS_CADENCE_PATH,
} from "@/lib/permissions";

// Billing > Collections Cadence edits the five `collections_cadence` rows that
// decide when the CRM chases money. The UI gate must mirror the table's RLS —
// never grant what the database would deny, or the page loads empty; never deny
// what it would grant, or an authorized seat loses the screen.
//
//   collections_cadence_read   has_finance_access() OR _has_functional_role(
//                              executive_director, app_manager, accounting_manager)
//   collections_cadence_write  _has_functional_role(executive_director, app_manager)
//   INSERT / DELETE            revoked for everyone
//
// _has_functional_role matches p_roles against functional_assignment.assigned_role
// OR any entry in functional_assignment.additional_roles, so both predicates must
// read the UNION. Checking the primary role alone denies seats the database
// allows — silently, with no error.

const ALL_ROLES = [
  "app_manager", "executive_director", "accounting_manager", "office_manager",
  "compliance_manager", "resident_services_coordinator", "placement_agent",
  "it_department", "home_admin", "home_director", "caregiver", null,
];

describe("canReadCollectionsCadence — mirrors collections_cadence_read", () => {
  it("INCLUDES the three named functional roles", () => {
    for (const role of ["executive_director", "app_manager", "accounting_manager"]) {
      expect(canReadCollectionsCadence(role, "user")).toBe(true);
    }
  });

  it("INCLUDES a platform admin — the standing half of has_finance_access()", () => {
    expect(canReadCollectionsCadence(null, "admin")).toBe(true);
    expect(canReadCollectionsCadence("caregiver", "admin")).toBe(true);
  });

  it("EXCLUDES the blanket-nav roles the RLS policy does not name", () => {
    // office_manager and compliance_manager short-circuit to true in canAccess
    // on functional role alone. RLS would hand them zero rows.
    for (const role of ["office_manager", "compliance_manager"]) {
      expect(canReadCollectionsCadence(role, "user")).toBe(false);
    }
  });

  it("EXCLUDES every other seat", () => {
    for (const role of [
      "resident_services_coordinator", "placement_agent", "it_department",
      "home_admin", "home_director", "caregiver", null,
    ]) {
      expect(canReadCollectionsCadence(role, "user")).toBe(false);
    }
  });
});

describe("canWriteCollectionsCadence — mirrors collections_cadence_write", () => {
  it("INCLUDES executive_director and app_manager, and nobody else", () => {
    for (const role of ALL_ROLES) {
      const expected = role === "executive_director" || role === "app_manager";
      expect(canWriteCollectionsCadence(role)).toBe(expected);
      expect(canWriteCollectionsCadence(role, [])).toBe(expected);
    }
  });

  it("EXCLUDES accounting_manager — it reads the cadence, it does not set it", () => {
    expect(canReadCollectionsCadence("accounting_manager", "user")).toBe(true);
    expect(canWriteCollectionsCadence("accounting_manager")).toBe(false);
  });

  it("is NOT granted by the platform role alone", () => {
    // The RLS predicate is _has_functional_role, not is_exec() — so unlike the
    // read predicate, this one takes no platformRole and cannot be widened by
    // one. A platform admin with no qualifying functional role still cannot
    // write, and can still read.
    expect(canWriteCollectionsCadence(null)).toBe(false);
    expect(canWriteCollectionsCadence("caregiver")).toBe(false);
    expect(canReadCollectionsCadence(null, "admin")).toBe(true);
  });

  it("never exceeds read access", () => {
    for (const role of ALL_ROLES) {
      if (canWriteCollectionsCadence(role)) {
        expect(canReadCollectionsCadence(role, "user")).toBe(true);
      }
    }
  });
});

describe("route gate — canAccess never out-grants the read predicate", () => {
  const probe = (fnRole, platformRole, additionalRoles = [], tabAccess = []) =>
    canAccess(fnRole, platformRole, COLLECTIONS_CADENCE_PATH, additionalRoles, tabAccess);

  // The guard is SUBTRACTIVE ONLY. It can deny a seat the rest of canAccess
  // would have let through; it never grants one the allow-lists withhold.
  it("never grants what the read predicate denies", () => {
    for (const role of ALL_ROLES) {
      for (const platformRole of ["admin", "user"]) {
        if (!canReadCollectionsCadence(role, platformRole)) {
          expect(probe(role, platformRole)).toBe(false);
        }
      }
    }
  });

  it("grants the three named roles", () => {
    for (const role of ["executive_director", "app_manager", "accounting_manager"]) {
      expect(probe(role, "user")).toBe(true);
    }
  });

  it("grants a platform admin carrying no functional role", () => {
    expect(probe(null, "admin")).toBe(true);
  });

  it("leaves a restrictive functional role on its own nav, platform admin or not", () => {
    // Platform 'admin' alone never bypasses nav (see canAccess). The guard lets
    // these seats past — has_finance_access() would too — and their own
    // allow-list is what still withholds the page.
    for (const role of ["caregiver", "home_admin", "placement_agent", "it_department"]) {
      expect(canReadCollectionsCadence(role, "admin")).toBe(true);
      expect(probe(role, "admin")).toBe(false);
    }
  });

  it("the deny-guard beats the blanket short-circuits", () => {
    // Both roles return true from canAccess for a normal Billing page…
    expect(canAccess("office_manager", "user", "/finance-collections")).toBe(true);
    expect(canAccess("compliance_manager", "user", "/finance-collections")).toBe(true);
    // …and are still blocked here.
    expect(probe("office_manager", "user")).toBe(false);
    expect(probe("compliance_manager", "user")).toBe(false);
  });

  it("a Billing tab_access grant does not open the cadence", () => {
    // The tab grant lights /finance-collections but must not widen past RLS.
    expect(canAccess("home_admin", "user", "/finance-collections", [], ["Billing"])).toBe(true);
    expect(probe("home_admin", "user", [], ["Billing"])).toBe(false);
  });

  it("accounting_manager reaches the route (it is in the allow-list)", () => {
    expect(probe("accounting_manager", "user")).toBe(true);
  });
});

// The live seat that exposed the primary-role-only bug: assigned
// resident_services_coordinator, carrying placement_agent and accounting_manager
// in additional_roles, platform role 'user'. RLS returns the cadence rows for it
// (_has_functional_role matches accounting_manager in additional_roles), so the
// client must not block the page in front of it.
const RSC_WITH_ACCOUNTING = ["placement_agent", "accounting_manager"];

describe("additional_roles — the union _has_functional_role actually checks", () => {
  it("READS with accounting_manager held only in additional_roles", () => {
    expect(
      canReadCollectionsCadence("resident_services_coordinator", "user", RSC_WITH_ACCOUNTING),
    ).toBe(true);
  });

  it("does NOT write with accounting_manager in additional_roles", () => {
    // accounting_manager reads the cadence wherever it is held; it never writes.
    expect(
      canWriteCollectionsCadence("resident_services_coordinator", RSC_WITH_ACCOUNTING),
    ).toBe(false);
  });

  it("plain resident_services_coordinator still cannot read", () => {
    expect(canReadCollectionsCadence("resident_services_coordinator", "user")).toBe(false);
    expect(canReadCollectionsCadence("resident_services_coordinator", "user", [])).toBe(false);
    expect(
      canReadCollectionsCadence("resident_services_coordinator", "user", ["placement_agent"]),
    ).toBe(false);
  });

  it("WRITES with executive_director or app_manager held in additional_roles", () => {
    for (const role of ["executive_director", "app_manager"]) {
      expect(canWriteCollectionsCadence("home_admin", [role])).toBe(true);
      expect(canReadCollectionsCadence("home_admin", "user", [role])).toBe(true);
    }
  });

  it("a non-qualifying additional role grants nothing", () => {
    expect(canReadCollectionsCadence("caregiver", "user", ["placement_agent", "home_admin"]))
      .toBe(false);
    expect(canWriteCollectionsCadence("caregiver", ["accounting_manager", "office_manager"]))
      .toBe(false);
  });

  it("tolerates a missing or malformed additional_roles", () => {
    for (const bad of [undefined, null, [], "accounting_manager", {}]) {
      expect(canReadCollectionsCadence("caregiver", "user", bad)).toBe(false);
      expect(canWriteCollectionsCadence("caregiver", bad)).toBe(false);
    }
    // A null primary role with a real additional role still resolves.
    expect(canReadCollectionsCadence(null, "user", ["accounting_manager"])).toBe(true);
  });

  it("the route gate honours it too — the live seat reaches the page", () => {
    expect(
      canAccess(
        "resident_services_coordinator",
        "user",
        COLLECTIONS_CADENCE_PATH,
        RSC_WITH_ACCOUNTING,
      ),
    ).toBe(true);
    // …and the same seat without accounting_manager does not.
    expect(
      canAccess(
        "resident_services_coordinator",
        "user",
        COLLECTIONS_CADENCE_PATH,
        ["placement_agent"],
      ),
    ).toBe(false);
  });
});
