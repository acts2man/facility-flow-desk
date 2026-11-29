// Who is OFFERED the Receipt control. The render-payment-receipt function refuses every login for whom
// public.can_use_billing_money_tables() is false (owner decision 2026-11-29); this client mirror only hides a button
// that would answer "not allowed". The rule itself has ONE client copy (billingContactWriteAccess.js, which has its own
// drift test against the migration text); here we pin the receipt question to the seats read on live on 2026-11-29.

import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { resolve, join } from "node:path";
import { canGetPaymentReceipt } from "@/lib/paymentReceiptAccess";
import { canWriteBillingContacts } from "@/lib/billingContactWriteAccess";
import { canAccess, canSeeResidentBillingTab } from "@/lib/permissions";

// The 8 active logins on live (2026-11-29): primary role, platform role, additional roles, tab grants, and what
// can_use_billing_money_tables() returned for each when called AS that login (rolled-back look; see the PR).
const LIVE_SEATS = [
  { name: "accounting_manager (Desiree)", functionalRole: "accounting_manager", platformRole: "user", additionalRoles: ["resident_services_coordinator", "placement_agent"], tabAccess: ["Facilities:care-homes", "Facilities:bed-lease", "Facilities:partner-facilities"], live: true },
  { name: "app_manager (Troy)", functionalRole: "app_manager", platformRole: "admin", additionalRoles: [], tabAccess: [], live: true },
  { name: "executive_director (Nina)", functionalRole: "executive_director", platformRole: "admin", additionalRoles: ["operations", "resident_services_coordinator"], tabAccess: [], live: true },
  { name: "office_manager (Esther)", functionalRole: "office_manager", platformRole: "user", additionalRoles: ["resident_services_coordinator", "placement_agent", "accounting_manager"], tabAccess: ["Facilities:bed-lease", "Facilities:care-homes", "Facilities:partner-facilities", "Workforce"], live: true },
  { name: "compliance_manager (Julie)", functionalRole: "compliance_manager", platformRole: "user", additionalRoles: [], tabAccess: ["Communications", "Documents", "Facilities:care-homes", "Residents", "Workforce"], live: false },
  { name: "compliance_manager (Pio)", functionalRole: "compliance_manager", platformRole: "user", additionalRoles: [], tabAccess: ["Communications", "Documents", "Facilities:care-homes", "Residents", "Workforce"], live: false },
  { name: "placement_agent (Mike)", functionalRole: "placement_agent", platformRole: "user", additionalRoles: [], tabAccess: [], live: false },
  { name: "placement_agent (Jose)", functionalRole: "placement_agent", platformRole: "user", additionalRoles: [], tabAccess: [], live: false },
];

describe("canGetPaymentReceipt", () => {
  it("agrees with what the database returned for each of the 8 active logins on live", () => {
    for (const s of LIVE_SEATS) expect(canGetPaymentReceipt(s), s.name).toBe(s.live);
    expect(LIVE_SEATS.filter((s) => s.live)).toHaveLength(4);
    expect(LIVE_SEATS.filter((s) => !s.live)).toHaveLength(4);
  });
  it("is the one shared seat rule, not a second copy", () => {
    for (const s of LIVE_SEATS) expect(canGetPaymentReceipt(s), s.name).toBe(canWriteBillingContacts(s));
  });
  it("by primary role alone: finance seats yes; Team Lead, placement agent, home roles, caregivers, IT no", () => {
    const yes = ["app_manager", "executive_director", "office_manager", "accounting_manager", "resident_services_coordinator"];
    const no = ["compliance_manager", "placement_agent", "home_director", "home_admin", "care_home_admin", "care_home_staff", "caregiver", "it_department"];
    for (const r of yes) expect(canGetPaymentReceipt({ functionalRole: r, platformRole: "user" }), r).toBe(true);
    for (const r of no) expect(canGetPaymentReceipt({ functionalRole: r, platformRole: "user" }), r).toBe(false);
  });
  it("an additional finance role or a Finance / Bank Activity tab grant is enough; an unrelated tab is not", () => {
    expect(canGetPaymentReceipt({ functionalRole: "placement_agent", additionalRoles: ["accounting_manager"] })).toBe(true);
    expect(canGetPaymentReceipt({ functionalRole: "compliance_manager", tabAccess: ["Finance"] })).toBe(true);
    expect(canGetPaymentReceipt({ functionalRole: "compliance_manager", tabAccess: ["Bank Activity:x"] })).toBe(true);
    expect(canGetPaymentReceipt({ functionalRole: "compliance_manager", tabAccess: ["Workforce", "Residents"] })).toBe(false);
  });
  it("fails closed on missing input", () => {
    expect(canGetPaymentReceipt()).toBe(false);
    expect(canGetPaymentReceipt(null)).toBe(false);
    expect(canGetPaymentReceipt({})).toBe(false);
  });
});

describe("who reaches the two receipt screens, and so who loses the button", () => {
  // PaymentHistory lives on the resident's Billing tab (/residents/:id); InvoiceDrawer on /finance-reports.
  const lost = (s) => !canGetPaymentReceipt(s);
  const reachesResidentBilling = (s) => canAccess(s.functionalRole, s.platformRole, "/residents/:id", s.additionalRoles, s.tabAccess) && canSeeResidentBillingTab(s.functionalRole);
  const reachesFinanceReports = (s) => canAccess(s.functionalRole, s.platformRole, "/finance-reports", s.additionalRoles, s.tabAccess);

  it("Team Leads reach BOTH screens today and lose the button on both (hence the hide)", () => {
    for (const s of LIVE_SEATS.filter((x) => x.functionalRole === "compliance_manager")) {
      expect(reachesResidentBilling(s), s.name).toBe(true);
      expect(reachesFinanceReports(s), s.name).toBe(true);
      expect(lost(s), s.name).toBe(true);
    }
  });
  it("placement agents already reach neither screen's receipt control (no Billing tab, no /finance-reports)", () => {
    for (const s of LIVE_SEATS.filter((x) => x.functionalRole === "placement_agent")) {
      expect(reachesResidentBilling(s), s.name).toBe(false);
      expect(reachesFinanceReports(s), s.name).toBe(false);
    }
  });
  it("every finance seat reaches a screen and keeps the button", () => {
    for (const s of LIVE_SEATS.filter((x) => x.live)) {
      expect(reachesResidentBilling(s) || reachesFinanceReports(s), s.name).toBe(true);
      expect(lost(s), s.name).toBe(false);
    }
  });
  it("home roles that can open a resident (caregiver, care-home staff / admin, home admin) lose it where the Billing tab shows", () => {
    for (const r of ["caregiver", "care_home_staff", "care_home_admin", "home_admin"]) {
      const s = { functionalRole: r, platformRole: "user", additionalRoles: [], tabAccess: [] };
      expect(reachesResidentBilling(s), r).toBe(true);
      expect(lost(s), r).toBe(true);
    }
  });
});

describe("the screens only render the Receipt control for a seat that may have one", () => {
  const read = (p) => readFileSync(resolve(process.cwd(), p), "utf8");
  const PH = read("src/components/billing/PaymentHistory.jsx");
  const ID = read("src/components/finance/InvoiceDrawer.jsx");
  const walk = (dir) => readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? (n === "__tests__" ? [] : walk(p)) : [p];
  });

  it("both screens import the hook and call it once", () => {
    for (const src of [PH, ID]) {
      expect(src).toMatch(/import \{ useCanGetPaymentReceipts \} from "@\/hooks\/useCanGetPaymentReceipts";/);
      expect(src.match(/useCanGetPaymentReceipts\(\)/g)).toHaveLength(1);
    }
  });
  it("PaymentHistory: both <ReceiptButton> uses (split-check header and single row) sit behind the flag", () => {
    const uses = [...PH.matchAll(/<ReceiptButton\b/g)].map((m) => m.index);
    expect(uses).toHaveLength(2);
    for (const i of uses) expect(PH.slice(Math.max(0, i - 120), i)).toMatch(/\{canGetReceipts && \(\s*$/);
  });
  it("InvoiceDrawer: the Receipt dropdown (View + Email) sits behind the flag", () => {
    expect(ID.match(/<DropdownMenu>/g)).toHaveLength(1);
    const i = ID.indexOf("<DropdownMenu>");
    expect(ID.slice(Math.max(0, i - 80), i)).toMatch(/\{canGetReceipts && \(\s*$/);
  });
  it("the Email dialog is mounted only by those two screens, so it can only open from a guarded control", () => {
    const mounts = walk(resolve(process.cwd(), "src"))
      .filter((f) => /\.(jsx|js)$/.test(f) && readFileSync(f, "utf8").includes("<EmailReceiptDialog"))
      .map((f) => f.replace(resolve(process.cwd()) + "/", ""))
      .sort();
    expect(mounts).toEqual(["src/components/billing/PaymentHistory.jsx", "src/components/finance/InvoiceDrawer.jsx"]);
  });
  it("the hook reads the REAL login (actual*), never the 'view as' values, and answers no when there is no login", () => {
    const hook = read("src/hooks/useCanGetPaymentReceipts.js");
    for (const k of ["actualFunctionalRole", "actualUser", "actualAdditionalRoles"]) expect(hook).toContain(k);
    expect(hook).not.toMatch(/auth\.(user|functionalRole|additionalRoles)\b/);
    expect(hook).toMatch(/if \(!auth\) return false;/);
  });
});
