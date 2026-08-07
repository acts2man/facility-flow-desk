import { describe, it, expect } from "vitest";
import {
  buildMasterCareExportModel,
  remitBadge,
  remitStatusLabel,
  remitSummaryLine,
  remitConfLabel,
  remitFullLine,
  projectionSummaryLine,
} from "@/lib/mastercareExportModel";

// Minimal RPC-shaped row. Only the fields the remittance layer reads matter.
const row = (over = {}) => ({
  facility_id: "fac-1",
  home_name: "#15 Abounding Peace",
  resident_id: "res-1",
  resident_name: "Jane Doe",
  invoice_number: "LLC01-INV-2026-0001",
  invoice_date: "2026-06-01",
  period_start: "2026-06-01",
  period_end: "2026-06-30",
  total: 1000,
  amount_paid: 0,
  balance: 1000,
  is_past_due: false,
  remit_state: null,
  remit_status: null,
  remit_process_date: null,
  remit_amount: null,
  remit_conf: null,
  ...over,
});

describe("remitBadge", () => {
  it("maps each state to its badge, and null state to no badge", () => {
    expect(remitBadge({ remit_state: "scheduled" }).label).toBe("MC SCHEDULED");
    expect(remitBadge({ remit_state: "processed" }).label).toBe("MC PROCESSED");
    expect(remitBadge({ remit_state: "processed_not_received" }).label)
      .toBe("MC PROCESSED — NOT RECEIVED");
    expect(remitBadge({ remit_state: null })).toBeNull();
    expect(remitBadge({})).toBeNull();
  });

  it("colors scheduled amber, processed blue, not-received red", () => {
    expect(remitBadge({ remit_state: "scheduled" }).className).toContain("amber");
    expect(remitBadge({ remit_state: "processed" }).className).toContain("blue");
    expect(remitBadge({ remit_state: "processed_not_received" }).className).toContain("red");
  });
});

describe("remitStatusLabel", () => {
  it("gives an export-column label per state", () => {
    expect(remitStatusLabel("scheduled")).toBe("Scheduled");
    expect(remitStatusLabel("processed")).toBe("Processed (in route)");
    expect(remitStatusLabel("processed_not_received")).toBe("Processed — Not Received");
    expect(remitStatusLabel(null)).toBe("");
  });
});

describe("remitSummaryLine", () => {
  it("formats the scheduled line with amount and MM/DD/YYYY date", () => {
    expect(remitSummaryLine({
      remit_state: "scheduled", remit_amount: 1234.5, remit_process_date: "2026-08-15",
    })).toBe("MasterCare scheduled payment — $1,234.50 (08/15/2026)");
  });

  it("formats the processed line with 'in route'", () => {
    expect(remitSummaryLine({
      remit_state: "processed", remit_amount: 900, remit_process_date: "2026-07-02",
    })).toBe("MasterCare processed payment — $900.00 on 07/02/2026 — in route");
  });

  it("formats the not-received line without an amount", () => {
    expect(remitSummaryLine({
      remit_state: "processed_not_received", remit_amount: 900, remit_process_date: "2026-05-01",
    })).toBe("MasterCare marked processed 05/01/2026 but not received after 30 days");
  });

  it("does not invent $0.00 or a bogus date when the RPC returned nulls", () => {
    const line = remitSummaryLine({ remit_state: "scheduled", remit_amount: null, remit_process_date: null });
    expect(line).toBe("MasterCare scheduled payment");
    expect(line).not.toContain("$");
  });

  it("reads a date-only value without a timezone shift", () => {
    // new Date('2026-03-01') is UTC midnight = 02/28 in Pacific — must not happen.
    expect(remitSummaryLine({ remit_state: "processed", remit_process_date: "2026-03-01" }))
      .toContain("03/01/2026");
  });

  it("returns '' when no remittance was reported", () => {
    expect(remitSummaryLine({ remit_state: null })).toBe("");
  });
});

describe("remitConfLabel / remitFullLine", () => {
  it("prefixes the confirmation number and omits it when absent", () => {
    expect(remitConfLabel({ remit_conf: "MC-99881" })).toBe("conf# MC-99881");
    expect(remitConfLabel({ remit_conf: null })).toBe("");
  });

  it("joins the summary and confirmation number for the flat exports", () => {
    expect(remitFullLine({
      remit_state: "processed", remit_amount: 500, remit_process_date: "2026-07-02", remit_conf: "MC-1",
    })).toBe("MasterCare processed payment — $500.00 on 07/02/2026 — in route · conf# MC-1");
  });
});

describe("buildMasterCareExportModel — remittance projection", () => {
  const rows = [
    row({ invoice_number: "A", balance: 1000, remit_state: "processed", remit_amount: 1000 }),
    row({ invoice_number: "B", balance: 500, remit_state: "scheduled", remit_amount: 500 }),
    row({ invoice_number: "C", balance: 300, is_past_due: true, remit_state: "processed", remit_amount: 300 }),
    row({ invoice_number: "D", balance: 200, is_past_due: true, remit_state: "scheduled", remit_amount: 200 }),
    row({ invoice_number: "E", balance: 400, is_past_due: true, remit_state: "processed_not_received" }),
    row({ invoice_number: "F", balance: 600, is_past_due: true }),
    row({ invoice_number: "G", balance: 100 }),
  ];
  const model = buildMasterCareExportModel(rows);

  it("leaves the real KPI totals untouched", () => {
    expect(model.totalOwing).toBe(3100);   // every invoice still counted
    expect(model.totalPastDue).toBe(1500); // C + D + E + F
  });

  it("keeps every invoice in its home/resident group and subtotal", () => {
    const res = model.homes[0].residents[0];
    expect(res.invoices).toHaveLength(7);
    expect(res.owing).toBe(3100);
    expect(model.homes[0].owing).toBe(3100);
  });

  it("projects owing net of processed + scheduled only", () => {
    // 3100 - (1000 + 300 processed) - (500 + 200 scheduled) = 1100
    expect(model.remittance.processedBalance).toBe(1300);
    expect(model.remittance.scheduledBalance).toBe(700);
    expect(model.remittance.projectedOwing).toBe(1100);
  });

  it("projects past due net of processed + scheduled only", () => {
    // 1500 - (300 processed + 200 scheduled) = 1000
    expect(model.remittance.projectedPastDue).toBe(1000);
  });

  it("does NOT treat processed_not_received as landing", () => {
    expect(model.remittance.notReceivedBalance).toBe(400);
    // E's 400 is still inside both projections.
    expect(model.remittance.projectedOwing).toBeGreaterThanOrEqual(400);
    expect(model.remittance.projectedPastDue).toBeGreaterThanOrEqual(400);
  });

  it("carries the remittance fields onto each masked invoice", () => {
    const inv = model.homes[0].residents[0].invoices[0];
    expect(inv.remit_state).toBe("processed");
    expect(inv.remit_amount).toBe(1000);
  });

  it("reports hasAny=false and an unchanged projection when nothing was reported", () => {
    const plain = buildMasterCareExportModel([row({ balance: 250 })]);
    expect(plain.remittance.hasAny).toBe(false);
    expect(plain.remittance.projectedOwing).toBe(250);
    expect(plain.remittance.projectedPastDue).toBe(0);
  });

  it("renders the shared 'if all reported payments land' headline", () => {
    expect(projectionSummaryLine(model))
      .toBe("If all reported payments land — Owing: $1,100.00 · Past Due: $1,000.00");
  });
});
