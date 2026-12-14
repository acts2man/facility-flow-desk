// Before/after guard: what every EXISTING role can open and see in the sidebar.
//
// Why this exists (My Homes overseer portal): adding a new role and new tabs
// must not change what any current seat sees. This test records, from the code
// as it stood BEFORE that work, two things for every existing functional role
// and several realistic account shapes:
//   1. canAccess() for every path the app routes or lists in a menu, and
//   2. the sidebar groups and items buildNavGroups() returns.
// It then fails if a later change alters either for any existing role.
//
// The baseline file was generated from `main` before the overseer work began:
//   UPDATE_BASELINE=1 npx vitest run src/lib/__tests__/existingRolesAccessBaseline.test.js
// Regenerate it ONLY for a change that is meant to alter an existing role's
// access, and say so in the pull request. The NEW role is deliberately not in
// this file; it has its own tests.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { canAccess } from "@/lib/permissions";
import { ALL_NAV_ITEMS, buildNavGroups } from "@/lib/navConfig";

const BASELINE = path.resolve(process.cwd(), "src/lib/__tests__/__baselines__/existing-roles-access.json");

// Every functional role that exists today, plus "no role" (null) for a platform
// admin or a brand-new login. The new overseer role is NOT listed here.
const EXISTING_ROLES = [
  "caregiver", "care_home_staff", "care_home_admin", "home_admin",
  "home_director", "care_home_director", "executive_director", "office_manager",
  "accounting_manager", "compliance_manager", "app_manager", "placement_agent",
  "resident_services_coordinator", "it_department", null,
];

// Account shapes: platform role x additional roles x tab grants.
const SHAPES = [];
for (const platformRole of ["user", "admin"]) {
  for (const additional of [[], ["operations"]]) {
    for (const tabs of [[], ["Facilities"], ["Workforce"], ["Facilities:care-homes", "Residents"]]) {
      SHAPES.push({ platformRole, additional, tabs });
    }
  }
}

function routePaths() {
  const src = fs.readFileSync(path.resolve(process.cwd(), "src/AuthenticatedRoutes.jsx"), "utf8");
  const found = new Set();
  for (const m of src.matchAll(/path="([^"]+)"/g)) found.add(m[1]);
  for (const item of ALL_NAV_ITEMS) if (item.path) found.add(item.path);
  // Turn route params into a concrete sample so the matcher sees a real path.
  const concrete = [...found]
    .filter((p) => p !== "*")
    .map((p) => p.replace(/:[A-Za-z0-9_]+/g, "sample"));
  return [...new Set(concrete)].sort();
}

function shapeKey(role, s) {
  return `${role ?? "none"}|${s.platformRole}|${s.additional.join("+") || "-"}|${s.tabs.join("+") || "-"}`;
}

function snapshot() {
  const paths = routePaths();
  const access = {};
  const nav = {};
  for (const role of EXISTING_ROLES) {
    for (const s of SHAPES) {
      const key = shapeKey(role, s);
      access[key] = paths.map((p) => (canAccess(role, s.platformRole, p, s.additional, s.tabs) ? "1" : "0")).join("");
      const groups = buildNavGroups(role, s.platformRole, s.additional, s.tabs)
        .map((g) => [g.label ?? null, (g.items || []).map((i) => `${i.label}|${i.path}|${i.built ? 1 : 0}`)]);
      nav[key] = crypto.createHash("sha1").update(JSON.stringify(groups)).digest("hex").slice(0, 16);
    }
  }
  return { paths, access, nav };
}

describe("existing roles: pages and menus are unchanged", () => {
  const now = snapshot();
  // Only when asked: record today's behaviour as the baseline.
  if (process.env.UPDATE_BASELINE === "1") {
    fs.writeFileSync(BASELINE, JSON.stringify(now, null, 1) + "\n");
  }
  const before = fs.existsSync(BASELINE) ? JSON.parse(fs.readFileSync(BASELINE, "utf8")) : null;

  it("has a recorded baseline", () => {
    expect(fs.existsSync(BASELINE)).toBe(true);
  });

  it("covers every existing role and account shape", () => {
    expect(before).not.toBeNull();
    expect(Object.keys(now.access).length).toBe(EXISTING_ROLES.length * SHAPES.length);
    expect(Object.keys(before.access).length).toBe(Object.keys(now.access).length);
  });

  it("no existing role gains or loses access to any page", () => {
    const changed = [];
    // Paths added since the baseline (new routes) are compared only for the
    // paths that existed then, so a NEW page must be invisible to old roles
    // through the second check below.
    const idx = new Map(now.paths.map((p, i) => [p, i]));
    for (const key of Object.keys(before.access)) {
      before.paths.forEach((p, i) => {
        const j = idx.get(p);
        if (j === undefined) return;
        if (before.access[key][i] !== now.access[key][j]) changed.push(`${key} -> ${p}: ${before.access[key][i]} became ${now.access[key][j]}`);
      });
    }
    expect(changed).toEqual([]);
  });

  it("no existing role can open a page that did not exist at baseline", () => {
    const baselinePaths = new Set(before.paths);
    const newPaths = now.paths.filter((p) => !baselinePaths.has(p));
    const opened = [];
    for (const role of EXISTING_ROLES) {
      for (const s of SHAPES) {
        for (const p of newPaths) {
          if (canAccess(role, s.platformRole, p, s.additional, s.tabs)) opened.push(`${shapeKey(role, s)} -> ${p}`);
        }
      }
    }
    // A role that already had blanket access (executive_director, app_manager,
    // office_manager, compliance_manager, or a platform admin with no role) may
    // reach any new page by design. Everyone else must not.
    const blanket = (k) => /^(executive_director|app_manager|office_manager|compliance_manager)\|/.test(k) || /^none\|admin\|/.test(k);
    // Deliberate, owner-decided exception (Administrator Certificates, 2026-12-12): the page is opened explicitly to its five
    // seats, which includes home_director (not a blanket role). Every OTHER role and shape must still be refused it.
    const adminCertSeat = (o) => /^home_director\|/.test(o) && o.endsWith(" -> /administrator-certificates");
    expect(opened.filter((o) => !blanket(o) && !adminCertSeat(o))).toEqual([]);
  });

  it("every existing role sees the same sidebar", () => {
    const changed = Object.keys(before.nav).filter((k) => before.nav[k] !== now.nav[k]);
    expect(changed).toEqual([]);
  });
});
