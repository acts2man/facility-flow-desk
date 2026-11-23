// Holds the client and migration 20261123041500 to one contract.
//
// Owner decision 2026-11-23: IT sees invoice processing status, delivery
// errors, scheduling and technical diagnostics -- not financial amounts.
//
// The failure this catches: a sensitive column reaching the view, a widget
// pointed back at the base table, or the amount being hidden in JSX while
// still crossing the wire.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  QUEUED_INVOICES_KEY,
  PORTAL_ERROR_INVOICES_KEY,
  INVOICE_OPERATIONAL_FIELDS,
  INVOICE_WITHHELD_FIELDS,
} from "@/lib/invoiceOperational";

const root = path.resolve(__dirname, "../../..");
const read = (p) => fs.readFileSync(path.join(root, p), "utf8");
const sql = read("supabase/migrations/20261123041500_accounting_invoice_limited_read.sql");
const viewBody = sql.slice(
  sql.indexOf("create or replace view public.accounting_invoice_operational"),
  sql.indexOf("comment on view public.accounting_invoice_operational"),
);

const IT_WIDGETS = [
  "src/components/invoice/QueuedInvoiceFlush.jsx",
  "src/components/system/AutomationHealthMonitor.jsx",
  "src/components/system/PayPortalClientErrors.jsx",
];

describe("invoice limited-read interface", () => {
  it("the view projects exactly the fields the client declares", () => {
    const projected = [...viewBody.matchAll(/^\s*ai\.([a-z_]+),?$/gm)].map((m) => m[1]);
    // `total` is projected through a case expression, not a bare ai.<col>.
    projected.push("total");
    expect(projected.sort()).toEqual([...INVOICE_OPERATIONAL_FIELDS].sort());
  });

  it("the amount is gated IN SQL, not by the client", () => {
    expect(viewBody).toMatch(
      /case\s+when\s+public\.can_read_billing_data\(\)\s+then\s+ai\.total\s+end\s+as\s+total/i,
    );
  });

  it.each(INVOICE_WITHHELD_FIELDS)("the view does not project %s", (col) => {
    expect(viewBody).not.toMatch(new RegExp(`ai\\.${col}\\b`));
  });

  it("the PDF url and the payment link are withheld, since each returns the amount another way", () => {
    expect(INVOICE_WITHHELD_FIELDS).toContain("pdf_url");
    expect(INVOICE_WITHHELD_FIELDS).toContain("stripe_payment_url");
  });

  it("the migration gates the base table's reads and leaves the write policies alone", () => {
    expect(sql).toMatch(/create policy accounting_invoice_select_billing_reader/);
    expect(sql).toMatch(/using \(public\.can_read_billing_data\(\)\)/);
    expect(sql).not.toMatch(/drop policy[^\n]*_(insert|update|delete)_billing_writer/);
  });

  it("the view is not security_invoker, so a gated seat can still read the diagnostics", () => {
    expect(sql).toMatch(/security_invoker\s*=\s*false/);
  });

  it.each(IT_WIDGETS)("%s reads the view, not the base table", (file) => {
    const src = read(file);
    expect(src).toMatch(/invoiceOperationalApi/);
    expect(src).not.toMatch(/entities\.AccountingInvoice\s*[?.]*\.\s*(list|filter)\(/);
  });

  it("the queue widget shows a dash, not a misleading $0, when the amount is withheld", () => {
    const src = read("src/components/invoice/QueuedInvoiceFlush.jsx");
    expect(src).toMatch(/inv\.total == null/);
  });

  it("both query keys are nested under the keys the widgets already used", () => {
    expect(QUEUED_INVOICES_KEY[0]).toBe("queued-invoices");
    expect(PORTAL_ERROR_INVOICES_KEY[0]).toBe("portal-error-invoices");
    expect(QUEUED_INVOICES_KEY.length).toBe(2);
    expect(PORTAL_ERROR_INVOICES_KEY.length).toBe(2);
  });

  it("the adapter registers the invoice view as readable", () => {
    expect(read("src/api/supabaseEntities.js")).toContain('"accounting_invoice_operational"');
  });

  it("every read falls back while the migration has not landed (CLAUDE.md section 11)", () => {
    const api = read("src/lib/invoiceOperationalApi.js");
    expect(api).toMatch(/isMissingRelationError/);
    // one fallback per exported reader
    expect(api.match(/isMissingRelationError\(error\)/g) || []).toHaveLength(3);
  });

  it("the SQL proof asserts an IT seat cannot get the amount from the base table", () => {
    const proof = read("supabase/tests/billing_rls/03_invoice_read_gate.sql");
    expect(proof).toMatch(/IT asking accounting_invoice directly gets no row and no amount/);
  });
});
