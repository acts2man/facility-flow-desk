import { describe, it, expect } from "vitest";
import { nextSnoozeState, snoozeBannerCopy, managerRoleFor } from "@/lib/snoozeLadder";

describe("nextSnoozeState — ladder transitions", () => {
  it("0->1, 1->2, 2->3 are allowed and normal", () => {
    for (const c of [0, 1, 2]) {
      const s = nextSnoozeState(c, false);
      expect(s).toMatchObject({ allowed: true, notifiesAuthor: false, requiresApproval: false });
    }
  });

  it("3->4 is allowed AND notifies the author", () => {
    const s = nextSnoozeState(3, false);
    expect(s.allowed).toBe(true);
    expect(s.notifiesAuthor).toBe(true);
    expect(s.requiresApproval).toBe(false);
  });

  it("4->5 is BLOCKED without manager approval", () => {
    const s = nextSnoozeState(4, false);
    expect(s.allowed).toBe(false);
    expect(s.requiresApproval).toBe(true);
  });

  it("4->5 is allowed exactly when manager approval is granted", () => {
    const s = nextSnoozeState(4, true);
    expect(s.allowed).toBe(true);
    expect(s.requiresApproval).toBe(false);
    expect(s.reason).toBe("approved");
  });

  it("5 and beyond: each snooze needs its own approval, with no hard maximum", () => {
    expect(nextSnoozeState(5, false)).toMatchObject({ allowed: false, requiresApproval: true });
    expect(nextSnoozeState(5, true).allowed).toBe(true);
    expect(nextSnoozeState(9, true).allowed).toBe(true);
    expect(nextSnoozeState(9, false).allowed).toBe(false);
  });

  it("coerces non-numeric counts to 0", () => {
    expect(nextSnoozeState(undefined, false).allowed).toBe(true);
    expect(nextSnoozeState(null, false).allowed).toBe(true);
  });
});

describe("snoozeBannerCopy — tone by attempt", () => {
  it("attempts 1 and 2 are neutral info", () => {
    expect(snoozeBannerCopy(0).tone).toBe("info");
    expect(snoozeBannerCopy(0).title).toBe("Snooze 1 of 3");
    expect(snoozeBannerCopy(1).tone).toBe("info");
    expect(snoozeBannerCopy(1).title).toBe("Snooze 2 of 3");
  });

  it("attempt 3 is amber 'Snooze 3 of 3'", () => {
    const b = snoozeBannerCopy(2);
    expect(b.tone).toBe("amber");
    expect(b.title).toBe("Snooze 3 of 3");
  });

  it("attempt 4 warns it will notify the named author", () => {
    const b = snoozeBannerCopy(3, "Jane Doe");
    expect(b.tone).toBe("amber");
    expect(b.body).toContain("Jane Doe");
    expect(b.requestApprovalMode).toBe(false);
  });

  it("attempt 5 is red and switches to request-approval mode", () => {
    const b = snoozeBannerCopy(4);
    expect(b.tone).toBe("red");
    expect(b.requestApprovalMode).toBe(true);
  });

  it("past 4 snoozes: a waiting request says so and offers no second request", () => {
    const b = snoozeBannerCopy(6, "x", { requested: true });
    expect(b.requestApprovalMode).toBe(false);
    expect(b.waitingForApproval).toBe(true);
  });

  it("past 4 snoozes with an approval granted: the snooze form is offered", () => {
    const b = snoozeBannerCopy(5, "x", { granted: true });
    expect(b.requestApprovalMode).toBe(false);
    expect(b.waitingForApproval).toBeFalsy();
  });
});

describe("managerRoleFor — approval routing", () => {
  it("maps each assignee role per spec", () => {
    expect(managerRoleFor("accounting_manager")).toBe("executive_director");
    expect(managerRoleFor("accounting")).toBe("accounting_manager");
    expect(managerRoleFor("home_admin")).toBe("home_director");
    expect(managerRoleFor("home_director")).toBe("executive_director");
    expect(managerRoleFor("office_manager")).toBe("executive_director");
    expect(managerRoleFor("resident_services_coordinator")).toBe("executive_director");
    expect(managerRoleFor("executive_director")).toBe("app_manager");
    expect(managerRoleFor("caregiver")).toBe("home_admin");
    expect(managerRoleFor("home_overseer")).toBe("home_director");
    expect(managerRoleFor("compliance_manager")).toBe("home_director");
  });

  it("falls back to executive_director for unknown roles", () => {
    expect(managerRoleFor("who_knows")).toBe("executive_director");
    expect(managerRoleFor(null)).toBe("executive_director");
  });
});
