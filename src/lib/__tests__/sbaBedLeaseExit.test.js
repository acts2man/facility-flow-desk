import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import {
  REVISED_SBA_ALERT_TYPE,
  SBA_REQUIRED_BED_LEASE_EXIT_ALERT_TYPE,
  isSbaResolveAlertType,
  sbaLinkPatch,
  bedLeaseExitWaiverNotes,
} from "@/lib/revisedSba";

const dir = "supabase/migrations/";
const file = readdirSync(dir).find((f) => f.endsWith("_sba_required_bed_lease_exit.sql"));
const sql = file ? readFileSync(dir + file, "utf8") : "";

describe("bed-lease exit SBA alert: client rules", () => {
  it("routes both SBA alert types to the SBA dialog and nothing else", () => {
    expect(isSbaResolveAlertType(REVISED_SBA_ALERT_TYPE)).toBe(true);
    expect(isSbaResolveAlertType(SBA_REQUIRED_BED_LEASE_EXIT_ALERT_TYPE)).toBe(true);
    expect(isSbaResolveAlertType("something_else")).toBe(false);
  });

  it("transfer alert upload still stamps the covered move-in date (unchanged)", () => {
    const p = sbaLinkPatch({ alertType: REVISED_SBA_ALERT_TYPE, lastMoveIn: "2026-08-19", documentId: "d1", userEmail: "a@b.c", now: "t" });
    expect(p.sba_revised_for_move_in).toBe("2026-08-19");
    expect(p.sba_revised_document_id).toBe("d1");
  });

  it("bed-lease exit upload never writes the transfer coverage date", () => {
    const p = sbaLinkPatch({ alertType: SBA_REQUIRED_BED_LEASE_EXIT_ALERT_TYPE, lastMoveIn: "2026-08-19", documentId: "d1", userEmail: null, now: "t" });
    expect("sba_revised_for_move_in" in p).toBe(false);
    expect(p.sba_revised_document_id).toBe("d1");
  });

  it("waiver note carries the typed reason", () => {
    expect(bedLeaseExitWaiverNotes("  MasterCare confirmed ")).toContain("MasterCare confirmed");
  });
});

describe("bed-lease exit SBA alert: migration text", () => {
  it("exists", () => expect(file).toBeTruthy());
  it("fires only on a change away from bed_lease", () => {
    expect(sql).toMatch(/after update of placement_type on public\.resident/i);
    expect(sql).toMatch(/old\.placement_type = 'bed_lease'/);
    expect(sql).toMatch(/new\.placement_type is not null/i);
    expect(sql).toMatch(/new\.placement_type <> 'bed_lease'/);
  });
  it("targets resident services, notifies accounting, links to the Billing tab", () => {
    expect(sql).toContain("'resident_services_coordinator'");
    expect(sql).toContain("array['accounting_manager']");
    expect(sql).toContain("?tab=billing");
  });
  it("dedupes by context_key and writes only system_alert", () => {
    expect(sql).toMatch(/not exists[\s\S]*context_key[\s\S]*resolved_at is null/i);
    expect(sql).not.toMatch(/(insert into|update|delete from)\s+public\.(accounting_invoice|billing_profile|assignment|bed|accounting_payment)\b/i);
  });
  it("does not touch sync_revised_sba_alerts", () => {
    expect(sql).not.toMatch(/function\s+public\.sync_revised_sba_alerts/i);
  });
  it("is locked down and destroys nothing", () => {
    expect(sql).toMatch(/revoke all on function public\.raise_sba_required_on_bed_lease_exit\(\) from public, anon, authenticated/i);
    expect(sql).not.toMatch(/\b(drop table|drop column|truncate|delete from)\b/i);
  });
});
