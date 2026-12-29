// submit-wrap-packet: the server's list of roles that may submit a wrap packet
// (WRAP_PACKET_ROLES, supabase/functions/_shared/wrapPacketAccess.ts) must be exactly the roles that can OPEN a screen
// with the Submit button, MINUS the seats leadership has excluded (EXCLUDED_BY_DECISION below). Those two screens, and nothing else, call the function:
//   1. the Billing tab of /residents/:id  (WrapPacketSection.jsx) - the tab is hidden for placement_agent
//      (canSeeResidentBillingTab) and the limited care view never shows it (isLimitedResidentViewer);
//   2. the activation wizard /activation/:residentId (ActivationSteps.jsx, Step6Summary).
// This is the drift alarm: change either side alone and this fails. It also pins the caller list, so a new caller (a
// third screen, another edge function, a cron job) cannot appear without somebody deciding who may use it.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { canAccess, canSeeResidentBillingTab, ROLE_NAV_ACCESS } from "@/lib/permissions";
import { isLimitedResidentViewer } from "@/lib/limitedResidentView";
import { WRAP_PACKET_SEND_ROLES, canSendWrapPacket } from "@/lib/wrapPacketSendAccess";
import {
  WRAP_PACKET_ROLES,
  resolveRole,
} from "../../../supabase/functions/_shared/wrapPacketAccess.ts";

const ROLES = [...new Set([
  ...Object.keys(ROLE_NAV_ACCESS),
  "executive_director", "office_manager", "compliance_manager", "app_manager",
  "care_home_director", "care_home_admin", "care_home_staff", "made_up_role",
])];

// What the UI does for a login with this PRIMARY role and nothing else (no additional role, no tab grant).
const canOpenBillingTab = (r) =>
  canAccess(r, "user", "/residents/abc", [], []) && !isLimitedResidentViewer(r, "user", [], []) && canSeeResidentBillingTab(r);
const canOpenWizard = (r) => canAccess(r, "user", "/activation/abc", [], []);
const uiAllows = (r) => canOpenBillingTab(r) || canOpenWizard(r);
// Seats that can open a Submit screen but are NOT allowed to send (leadership decision: compliance_manager / Team Lead).
// They keep the screens (uploads, the other wizard steps, "Mark as Submitted (outside CRM)"); only the send is refused,
// and the send control is hidden for them (useCanSendWrapPacket) so they never meet an error toast.
// placement_agent (2026-12-28) opens the activation wizard to activate, but sends the Wrap packet from the LEAD card
// (mc-referral-send), not from the resident side, so the resident-side send stays with the five approved roles.
const EXCLUDED_BY_DECISION = ["compliance_manager", "placement_agent"];
const mayCallFunction = (r) => uiAllows(r) && !EXCLUDED_BY_DECISION.includes(r);

describe("WRAP_PACKET_ROLES is exactly the set of primary roles that can open a Submit screen", () => {
  for (const r of ROLES) {
    it(`${r}: server ${WRAP_PACKET_ROLES.includes(r) ? "allows" : "refuses"}; screen ${uiAllows(r) ? "opens" : "closed"}; send control ${canSendWrapPacket({ functionalRole: r }) ? "shown" : "hidden"}`, () => {
      expect(WRAP_PACKET_ROLES.includes(r)).toBe(mayCallFunction(r));
      // the client's "show the send control" rule is the SAME list as the server's gate
      expect(canSendWrapPacket({ functionalRole: r })).toBe(WRAP_PACKET_ROLES.includes(r));
    });
  }

  it("the allowed list is the five roles leadership approved (no more, no fewer); the client list is the same five", () => {
    const five = ["accounting_manager", "app_manager", "executive_director", "office_manager", "resident_services_coordinator"];
    expect([...WRAP_PACKET_ROLES].sort()).toEqual(five);
    expect([...WRAP_PACKET_SEND_ROLES].sort()).toEqual(five);
  });

  it("compliance_manager (Team Lead) still opens BOTH screens, so the wizard's other steps keep working, but may not send", () => {
    expect(canOpenBillingTab("compliance_manager")).toBe(true);
    expect(canOpenWizard("compliance_manager")).toBe(true);
    expect(WRAP_PACKET_ROLES.includes("compliance_manager")).toBe(false);
    expect(canSendWrapPacket({ functionalRole: "compliance_manager" })).toBe(false);
  });

  it("placement_agent, it_department and every home-level seat are refused", () => {
    for (const r of ["placement_agent", "it_department", "caregiver", "home_admin", "home_director",
      "care_home_staff", "care_home_admin", "care_home_director"]) {
      expect(WRAP_PACKET_ROLES.includes(resolveRole("user", r))).toBe(false);
    }
  });

  it("accounting_manager gets in through the Billing tab only (it has no wizard route)", () => {
    expect(canOpenBillingTab("accounting_manager")).toBe(true);
    expect(canOpenWizard("accounting_manager")).toBe(false);
  });

  it("the client rule fails closed, and a platform admin with no role resolves to app_manager like the server", () => {
    expect(canSendWrapPacket()).toBe(false);
    expect(canSendWrapPacket(null)).toBe(false);
    expect(canSendWrapPacket({})).toBe(false);
    expect(canSendWrapPacket({ functionalRole: null, platformRole: "user" })).toBe(false);
    expect(canSendWrapPacket({ functionalRole: null, platformRole: "admin" })).toBe(true);
    expect(canSendWrapPacket({ functionalRole: "placement_agent", platformRole: "admin" })).toBe(false);
    expect(canSendWrapPacket({ functionalRole: "executive_director", additionalRoles: ["compliance_manager"] })).toBe(true);
    expect(canSendWrapPacket({ functionalRole: "compliance_manager", additionalRoles: ["executive_director"], tabAccess: ["Finance"] })).toBe(false);
  });

  it("a platform admin with no role row is app_manager, as AuthContext does; a plain user with none is nobody", () => {
    expect(resolveRole("admin", null)).toBe("app_manager");
    expect(canAccess(null, "admin", "/residents/abc", [], [])).toBe(true);
    expect(resolveRole("user", null)).toBe(null);
    expect(canAccess(null, "user", "/residents/abc", [], [])).toBe(false);
    // is_admin alone is not platform admin on the client (auth.me() never passes it)
    expect(resolveRole(undefined, "")).toBe(null);
  });

  it("legacy role names are normalised the way AuthContext normalises them", () => {
    expect(resolveRole("user", "care_home_admin")).toBe("home_admin");
    expect(resolveRole("user", "care_home_director")).toBe("home_director");
    expect(resolveRole("user", "care_home_staff")).toBe("caregiver");
  });

  it("an additional role can only ever ADD UI access, never remove it (the server ignores them, so it is the stricter side)", () => {
    for (const r of ROLES) for (const a of ROLES) {
      if (uiAllows(r)) {
        expect(canAccess(r, "user", "/residents/abc", [a], []) || canAccess(r, "user", "/activation/abc", [a], [])).toBe(true);
      }
    }
  });
});

// ── Callers ──────────────────────────────────────────────────────────────────────────────────────
const root = process.cwd();
function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name === "node_modules" || e.name === ".git" || e.name === "dist") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (/\.(js|jsx|ts|tsx|sql|mjs)$/.test(e.name)) out.push(p);
  }
  return out;
}
const rel = (p) => path.relative(root, p).split(path.sep).join("/");

describe("who calls submit-wrap-packet (every caller was listed and checked before the gate was written)", () => {
  it("the only in-app callers are the two screens, through the one dispatcher route", () => {
    const callers = walk(path.join(root, "src"))
      .filter((p) => !p.includes("/__tests__/"))
      .filter((p) => /invoke\(\s*["']submitWrapPacket["']/.test(fs.readFileSync(p, "utf8")))
      .map(rel).sort();
    expect(callers).toEqual([
      "src/components/activation/ActivationSteps.jsx",
      "src/components/billing/WrapPacketSection.jsx",
    ]);
    const dispatcher = fs.readFileSync(path.join(root, "src/api/base44Client.js"), "utf8");
    expect(dispatcher).toMatch(/submitWrapPacket:\s*\{\s*edge:\s*"submit-wrap-packet"\s*\}/);
  });

  it("no other edge function calls it", () => {
    const fnDir = path.join(root, "supabase/functions");
    const hits = walk(fnDir)
      .filter((p) => !p.includes("/__tests__/") && !rel(p).startsWith("supabase/functions/submit-wrap-packet/"))
      .filter((p) => /functions\/v1\/submit-wrap-packet|invoke\(\s*["']submit-wrap-packet["']/.test(fs.readFileSync(p, "utf8")))
      .map(rel);
    expect(hits).toEqual([]);
  });

  it("no migration (cron job, database function, trigger) calls it over HTTP", () => {
    const hits = walk(path.join(root, "supabase/migrations"))
      .filter((p) => /functions\/v1\/submit-wrap-packet/.test(fs.readFileSync(p, "utf8")))
      .map(rel);
    expect(hits).toEqual([]);
  });

  it("both screens offer the send control only through useCanSendWrapPacket (the same list as the server), and nothing else role-gates it", () => {
    for (const f of ["src/components/billing/WrapPacketSection.jsx", "src/components/activation/ActivationSteps.jsx"]) {
      const s = fs.readFileSync(path.join(root, f), "utf8");
      expect(s, f).toMatch(/import \{ useCanSendWrapPacket \} from "@\/hooks\/useCanSendWrapPacket"/);
      expect(s, f).toMatch(/const canSend = useCanSendWrapPacket\(\);/);
      const around = s.slice(Math.max(0, s.indexOf('invoke("submitWrapPacket"') - 1500), s.indexOf('invoke("submitWrapPacket"') + 200);
      expect(around, f).not.toMatch(/functionalRole|canAccess\(/);   // no ad-hoc role checks beside the call
    }
    // the hook decides from the REAL login (actual*), never "view as"
    const hook = fs.readFileSync(path.join(root, "src/hooks/useCanSendWrapPacket.js"), "utf8");
    expect(hook).toContain("auth.actualFunctionalRole");
    expect(hook).not.toMatch(/auth\.functionalRole|auth\.user\b/);
  });
});
