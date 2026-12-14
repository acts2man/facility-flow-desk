// Overseer uses the staff PCP & Transportation tab and the staff hold dialog (Troy 2026-12-04). Pins WHO can use them; no copy exists.
import { describe, it, expect } from "vitest";
import { readFileSync, existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { hasPermission, canEditPCP } from "@/lib/permissions";
const root = join(__dirname, "..", "..", "..");
const src = (p) => readFileSync(join(root, p), "utf8");

describe("permissions", () => {
  it("the overseer seat gets manage_transportation and PCP edit, and nothing else changes", () => {
    expect(hasPermission("home_overseer", "user", "manage_transportation")).toBe(true);
    expect(canEditPCP("home_overseer", "user")).toBe(true);
    for (const role of ["caregiver", "care_home_staff", "care_home_admin", "home_director", "home_admin", "placement_agent"]) {
      if (role !== "home_admin") expect(hasPermission(role, "user", "manage_transportation"), role).toBe(false);
    }
    for (const p of ["manage_gl", "view_accounting", "manage_payments", "view_resident_billing"]) expect(hasPermission("home_overseer", "user", p), p).toBe(false);
  });
});

describe("one source of truth", () => {
  it("the separate overseer transportation copy is gone and her page mounts the staff tab", () => {
    expect(existsSync(join(root, "src/components/overseer/resident/OverseerTransportTab.jsx"))).toBe(false);
    expect(existsSync(join(root, "src/lib/overseerTransportRules.js"))).toBe(false);
    const view = src("src/components/residents/OverseerResidentView.jsx");
    expect(view).toContain('import TransportationTab from "@/components/residents/TransportationTab"');
    expect(view).not.toContain("OverseerTransportTab");
  });
  it("the staff tab carries no overseer-specific branch", () => {
    const tab = src("src/components/residents/TransportationTab.jsx");
    expect(tab).not.toMatch(/home_overseer|isOverseer|canUseOverseerPortal|OverseerTransport/);
  });
  it("the hold dialog change is one optional prop; staff still read payer_alias", () => {
    const d = src("src/components/billing/HoldEventDialog.jsx");
    expect(d).toContain("payerAliases: payerAliasesProp");
    expect(d).toContain("enabled: !payerAliasesProp");
    expect(d).toContain('queryFn: () => base44.entities.PayerAlias.list("alias")');
    const staff = src("src/pages/ResidentDetail.jsx");
    expect(staff).not.toContain("payerAliases=");
  });
  it("her page feeds the dialog from the two read-only functions, with no amount column", () => {
    const view = src("src/components/residents/OverseerResidentView.jsx");
    expect(view).toContain("billingProfiles={overseerPayerProfiles}");
    expect(view).toContain("payerAliases={overseerPayerAliases}");
    const mig = readdirSync(join(root, "supabase/migrations")).find((f) => /overseer_hold_payer_reads/.test(f));
    const sql = src(`supabase/migrations/${mig}`);
    expect(mig.slice(0, 14) >= "20261204013000").toBe(true);
    expect(sql).toMatch(/revoke all on function public\.overseer_resident_payer_profiles\(uuid\) from public, anon/);
    expect(sql).toMatch(/revoke all on function public\.overseer_payer_aliases\(\) from public, anon/);
    for (const bad of ["rate_amount", "default_rate", "late_fee", "payer_email", "billing_contact", "notes"]) expect(sql.replace(/--.*$/gm, ""), bad).not.toContain(bad);
    expect(sql).toContain("notify pgrst, 'reload schema'");
  });
  it("the ride-delete and PCS-upload migration is narrow", () => {
    const mig = readdirSync(join(root, "supabase/migrations")).find((f) => /overseer_ride_delete_and_pcs_upload/.test(f));
    const sql = src(`supabase/migrations/${mig}`).replace(/--.*$/gm, "");
    expect(sql).toContain("overseer_can_access_resident(resident_id::text)");
    expect(sql).toContain("document_type = 'pcs_form'");
    expect(sql).not.toMatch(/\bpni_transaction\b|\bvendor\b|\bcontractor_payment\b/);
    expect(sql).toContain("notify pgrst, 'reload schema'");
  });
});
