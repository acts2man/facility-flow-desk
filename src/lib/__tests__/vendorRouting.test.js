import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  fixedByValue, parseFixedByChoice, fixedByChip, overseerVendorLine, suggestionFor, defaultSelectedJobs,
  groupJobsByHome, workOrderFileName, workOrderBlockedReason, parseAmount, buildBillLines,
} from "@/lib/vendorRouting";
import { buildWorkOrderPdf } from "@/lib/vendorWorkOrderPdf";

const MIG = fs.readFileSync(path.resolve(__dirname, "../../../supabase/migrations/20261221201500_maintenance_vendor_routing.sql"), "utf8");

describe("who fixes it", () => {
  it("maps a repair to the Select value", () => {
    expect(fixedByValue({})).toBe("");
    expect(fixedByValue({ fixed_by: "self" })).toBe("self");
    expect(fixedByValue({ fixed_by: "vendor", maint_vendor_id: "abc" })).toBe("v:abc");
    expect(fixedByValue({ fixed_by: "vendor", vendor_other_name: "Joe" })).toBe("other");
  });
  it("parses a choice into the RPC arguments", () => {
    expect(parseFixedByChoice("self")).toEqual({ fixedBy: "self", vendorId: null, otherName: null });
    expect(parseFixedByChoice("v:abc")).toEqual({ fixedBy: "vendor", vendorId: "abc", otherName: null });
    expect(parseFixedByChoice("other", "  Joe's   Plumbing ")).toEqual({ fixedBy: "vendor", vendorId: null, otherName: "Joe's Plumbing" });
    expect(parseFixedByChoice("other", "  ").error).toMatch(/name/);
    expect(parseFixedByChoice("other", "Other").error).toMatch(/real name/);
    expect(parseFixedByChoice("other", "x".repeat(81)).error).toMatch(/80/);
    expect(parseFixedByChoice("")).toEqual({ fixedBy: null, vendorId: null, otherName: null });
  });
  it("chips say in house, not sent, or sent with the date", () => {
    expect(fixedByChip({})).toBeNull();
    expect(fixedByChip({ fixed_by: "self" }).label).toMatch(/In house/);
    expect(fixedByChip({ fixed_by: "vendor", vendor_name: "Cesar Salas" })).toEqual({ label: "Vendor: Cesar Salas (not sent yet)", tone: "warn" });
    expect(fixedByChip({ fixed_by: "vendor", vendor_name: "Cesar Salas", vendor_sent_at: "2026-12-21T20:00:00Z" }).label).toBe("Sent to Cesar Salas Dec 21");
  });
  it("the overseer line names the vendor and never the payment note", () => {
    expect(overseerVendorLine({ fixed_by: "self" })).toBeNull();
    const line = overseerVendorLine({ fixed_by: "vendor", vendor_name: "CJ the bug guy", vendor_sent_at: "2026-12-21T20:00:00Z", vendor_payment_note: "Paid by Zelle" });
    expect(line).toBe("Sent to vendor (CJ the bug guy) on Dec 21");
    expect(line).not.toMatch(/Zelle/);
  });
  it("suggests only while nobody is picked", () => {
    expect(suggestionFor({ suggested_vendor_id: "v", suggested_vendor_name: "Cesar Salas" })).toEqual({ id: "v", name: "Cesar Salas" });
    expect(suggestionFor({ fixed_by: "self", suggested_vendor_id: "v" })).toBeNull();
    expect(suggestionFor({})).toBeNull();
  });
});

describe("work orders", () => {
  const jobs = [
    { task_id: "a", facility_id: "f9", home_number: "9", home_name: "Oak", vendor_sent_at: null },
    { task_id: "b", facility_id: "f9", home_number: "9", home_name: "Oak", vendor_sent_at: "2026-12-20" },
    { task_id: "c", facility_id: "f31", home_number: "31", home_name: "Elm", vendor_sent_at: null },
  ];
  it("ticks the jobs not sent yet, or all when every job was sent", () => {
    expect(defaultSelectedJobs(jobs)).toEqual(["a", "c"]);
    expect(defaultSelectedJobs(jobs.map((j) => ({ ...j, vendor_sent_at: "x" })))).toEqual(["a", "b", "c"]);
  });
  it("groups by home in order", () => {
    const g = groupJobsByHome(jobs);
    expect(g.map((h) => h.home_number)).toEqual(["9", "31"]);
    expect(g[0].jobs).toHaveLength(2);
  });
  it("file name and blocked reason", () => {
    expect(workOrderFileName("Joe's Plumbing & Co", 12)).toBe("Work-order-12-Joe-s-Plumbing-Co.pdf");
    expect(workOrderBlockedReason({ selectedCount: 0 })).toMatch(/Tick/);
    expect(workOrderBlockedReason({ selectedCount: 2 })).toBeNull();
  });
  it("builds a PDF with the jobs (no payment note)", () => {
    const doc = buildWorkOrderPdf({ orderNo: 7, vendor: { name: "Cesar Salas", payment_note: "Only paid by check" },
      homes: groupJobsByHome([{ ...jobs[0], item_label: "Fridge", note: "warm", home_address: "1 Oak St", photo_paths: [] }]), dateText: "Dec 21, 2026" });
    const out = doc.output();
    expect(out).toContain("Maintenance work order #7");
    expect(out).toContain("1 Oak St");
    expect(out).not.toContain("Only paid by check");
  });
});

describe("pay the vendor", () => {
  it("parses dollar amounts", () => {
    expect(parseAmount("$1,200.50")).toBe(1200.5);
    expect(parseAmount("12.345")).toBeNull();
    expect(parseAmount("abc")).toBeNull();
  });
  it("builds lines per home, skipping blanks", () => {
    const homes = [{ facility_id: "f9", home_number: "9" }, { facility_id: "f31", home_number: "31" }];
    expect(buildBillLines(homes, { f9: "120", f31: "80.50" })).toEqual({ lines: [{ facility_id: "f9", amount: 120 }, { facility_id: "f31", amount: 80.5 }], total: 200.5 });
    expect(buildBillLines(homes, { f9: "120" }).lines).toHaveLength(1);
    expect(buildBillLines(homes, {}).error).toMatch(/at least one/);
    expect(buildBillLines(homes, { f9: "0" }).error).toMatch(/Home 9/);
    expect(buildBillLines(homes, { f9: "200000" }).error).toMatch(/100,000/);
  });
});

describe("migration safety", () => {
  it("both new tables are locked and every new definer function revokes anon", () => {
    for (const t of ["maintenance_vendor", "maintenance_work_order", "maintenance_vendor_suggestion", "maintenance_vendor_bill"]) {
      expect(MIG).toContain(`alter table public.${t} enable row level security;`);
      expect(MIG).toContain(`revoke all on public.${t} from public, anon, authenticated;`);
    }
  });
  it("writes no money table", () => {
    for (const t of ["accounting_payment", "accounting_invoice", "contractor_payment", "check_register", "billing_profile"]) {
      expect(MIG).not.toMatch(new RegExp(`(insert into|update)\\s+public\\.${t}\\b`));
    }
  });
  it("seeds Troy's four vendors with their payment notes", () => {
    expect(MIG).toContain("('CJ the bug guy', 'Pest control', 'Paid by Zelle', 10");
    expect(MIG).toContain("'Only paid by Zelle from the SSC Main account'");
    expect(MIG).toContain("'Only paid by check'");
  });
  it("the overseer tab never returns the vendor payment note", () => {
    const tab = MIG.slice(MIG.indexOf("create or replace function public.home_repairs_read"));
    expect(tab).not.toContain("payment_note");
  });
});
