// A payer with its own invoice form (payer_alias.invoice_form_template): the form is filled and attached, its contacts are
// copied, and an invoice whose form cannot be filled goes to a person instead of out. Real handler, real PDF, fake DB and Resend.
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { PDFDocument } from "pdf-lib";
import { makeHarness, invoice, Harness } from "../../_shared/__tests__/helpers/edgeHarness.ts";
import { avfsRows, fillPayerInvoiceForm } from "../../_shared/payerInvoiceForm.ts";

vi.mock("https://esm.sh/@supabase/supabase-js@2.45.0", () => ({
  createClient: () => (globalThis as any).__fakeSupa,
}));

const line = (start: string, end: string, days: number, over: any = {}) =>
  ({ start, end, days, hospital: false, rate: 150, amount: days * 150, after_hospital: false, before_hospital: false, ...over });
const away = (start: string, end: string, days: number) => line(start, end, days, { hospital: true, rate: 0, amount: 0 });
const month = {
  ok: true, template: "avfs_invoice", invoice_number: "LLC0005-INV-2026-0099", invoice_date: "2026-12-31",
  period_start: "2026-12-01", period_end: "2026-12-31", facility_name: "Oak House", facility_address: "1 Oak St, Sacramento, CA",
  contact_person: "Licensee Name", contact_phone: "916-555-0100", member_first_name: "Pat", member_last_name: "Doe", member_id: "90000000A",
  lines: [line("2026-12-01", "2026-12-31", 31)], hospital_stays: [], hospital_days: 0, billed_days: 31, total: 4650,
};
const hospitalMonth = {
  ...month, hospital_stays: [{ out: "2026-12-10", back: "2026-12-15" }, { out: "2026-12-20", back: "2026-12-21" }],
  hospital_days: 4, billed_days: 27, total: 4050,
  lines: [line("2026-12-01", "2026-12-10", 10, { before_hospital: true }), away("2026-12-11", "2026-12-14", 4),
    line("2026-12-15", "2026-12-31", 17, { after_hospital: true })],
};

let h: Harness;
let form: any;
const inv = () => h.db.tables.accounting_invoice[0];
const send = (body: any = {}) => h.callSendInvoices({ invoice_ids: ["inv-1"], ...body });
const sendNow = (body: any = {}) => h.callSendInvoices({ invoice_id: "inv-1", ...body });
const TO = "billing@payer.example", CC = ["one@payer.example", "two@payer.example"];

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2027-01-01T16:20:00.000Z"));
  h = await makeHarness(() => import("../index.ts"), () => import("../../send-collections-reminders/index.ts"));
  h.db.tables.accounting_invoice = [invoice({ delivery_status: "queued", delivered_at: null, resend_id: null, delivery_attempts: 0,
    last_delivery_attempted_at: null, scheduled_send_at: "2027-01-01T16:00:00.000Z", total: 4650, balance: 4650, stripe_link_amount: 4650 })];
  h.db.tables.payer_alias = [{ id: "pa-1", alias: "Payer Co", canonical: "payer_co", invoice_email: TO, invoice_cc_emails: CC, invoice_form_template: "avfs_invoice" }];
  h.db.tables.billing_profile = [{ id: "bp-1", payer_email: null }];
  form = month;
  h.db.rpcs.payer_invoice_form_data = vi.fn(() => form);
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("send-invoices with a payer form", () => {
  it.each([["sweep", () => h.sweep()], ["Send now", () => send()]])("%s: attaches our PDF and theirs, copies their contacts", async (_n, go) => {
    await go();
    expect(h.resendCalls).toHaveLength(1);
    const p = h.resendCalls[0];
    expect(p.to).toEqual([TO]);
    expect(p.cc).toEqual(CC);
    expect(p.attachments.map((a: any) => a.filename)).toEqual(["invoice-LLC0005-INV-2026-0099.pdf", "Payer-Co-invoice-form-LLC0005-INV-2026-0099.pdf"]);
    expect((await PDFDocument.load(p.attachments[1].content)).getPageCount()).toBe(1);
    expect(inv().delivery_status).toBe("sent");
    expect(h.db.tables.invoice_delivery_log[0].recipients).toEqual([TO, ...CC]);
  });

  it("a retry after an unreadable answer sends the same bytes under the same key", async () => {
    await h.sweep();
    const first = JSON.stringify(h.resendCalls[0]);
    Object.assign(inv(), { delivery_status: "queued", delivered_at: null, resend_id: null });
    h.db.tables.invoice_delivery_log = [];
    vi.setSystemTime(new Date("2027-01-01T17:20:00.000Z"));
    await h.sweep();
    expect(JSON.stringify(h.resendCalls[1])).toBe(first);
    expect(h.resendKeys[1]).toBe(h.resendKeys[0]);
    expect(h.delivered).toHaveLength(1);
  });

  it.each([
    ["the database refuses", () => { form = { ok: false, template: "avfs_invoice", error: "no Anthem member ID on file for this resident (Insurance tab)" }; }, "no Anthem member ID"],
    ["the lines do not add up", () => { form = { ...month, total: 4500 }; }, "do not add up"],
    ["an unknown form", () => { form = { ...month, template: "other" }; }, "no payer invoice form"],
    ["nothing to bill", () => { Object.assign(inv(), { total: 0, balance: 0 }); }, "nothing to bill"],
  ])("%s: not emailed, handed to a person with the reason", async (_n, arrange, reason) => {
    arrange();
    await send();
    expect(h.resendCalls).toHaveLength(0);
    expect(inv().delivery_status).toBe("manual_delivery_required");
    expect(inv().last_delivery_error).toContain(reason);
    expect(h.db.tables.system_alert).toHaveLength(1);
    expect(h.db.tables.system_alert[0].description).toContain(reason);
  });

  it("form data that cannot be read is a failed attempt, not a send without the form", async () => {
    h.db.rpcs.payer_invoice_form_data = () => { throw new Error("down"); };
    await h.sweep();
    expect(h.resendCalls).toHaveLength(0);
    expect(inv().delivery_status).toBe("failed");
  });

  it.each([
    ["the invoice", () => { inv().delivery_email = "other@example.com"; }],
    ["the billing profile", () => { h.db.tables.billing_profile[0].payer_email = "old-payer@example.com"; }],
  ])("a different address on %s: the form goes to nobody", async (_n, arrange) => {
    arrange();
    await send();
    expect(h.resendCalls).toHaveLength(0);
    expect(inv().delivery_status).toBe("manual_delivery_required");
    expect(inv().last_delivery_error).toContain("a different one");
  });

  it("Send now works again once the reason is cleared", async () => {
    inv().delivery_email = "other@example.com";
    await sendNow();
    inv().delivery_email = null;
    await sendNow();
    expect(h.resendCalls).toHaveLength(1);
    expect(h.resendCalls[0].to).toEqual([TO]);
    expect(inv().delivery_status).toBe("sent");
  });

  it("a refused resend keeps the warning that an earlier email may have gone out", async () => {
    Object.assign(inv(), { delivery_status: "manual_delivery_required", last_delivery_error: "Accepted by Resend but not recorded. Do not resend." });
    form = { ...month, total: 4500 };
    await sendNow({ confirm_resend: true });
    expect(inv().last_delivery_error).toContain("Do not resend");
    form = month;
    await sendNow();
    expect(h.resendCalls).toHaveLength(0);
  });

  it("a refused resend leaves a delivered invoice delivered", async () => {
    await send();
    form = { ...month, total: 4500 };
    await send({ force: true, confirm_resend: true, allow_resend: true });
    expect(h.resendCalls).toHaveLength(1);
    expect(inv().delivery_status).toBe("sent");
    expect(inv().last_delivery_error).toContain("do not add up");
  });

  it("sandbox never reaches their contacts", async () => {
    h.db.tables.app_config.find((r) => r.key === "email_sandbox")!.value = "on";
    await send();
    expect(JSON.stringify([h.resendCalls[0].to, h.resendCalls[0].cc ?? null, h.resendCalls[0].bcc ?? null])).not.toContain("payer.example");
  });

  it("a reminder and a past-due notice go out as before: no form, no copies", async () => {
    Object.assign(inv(), { delivery_status: "sent", delivered_at: "2027-01-01T10:00:00Z", resend_id: "re_1" });
    await send({ reminder: true, days_until_due: 7 });
    Object.assign(inv(), { pending_past_due_notice: true, delivery_status: "queued" });
    await h.sweep();
    expect(h.resendCalls).toHaveLength(2);
    for (const p of h.resendCalls) { expect(p.attachments).toHaveLength(1); expect(p.cc).toBeUndefined(); }
    expect(h.db.rpcs.payer_invoice_form_data).not.toHaveBeenCalled();
  });

  it("every other payer is untouched", async () => {
    Object.assign(h.db.tables.payer_alias[0], { invoice_form_template: null });
    await send();
    expect(h.resendCalls[0].attachments).toHaveLength(1);
    expect(h.resendCalls[0].cc).toBeUndefined();
    expect(h.db.rpcs.payer_invoice_form_data).not.toHaveBeenCalled();
  });
});

describe("the form itself", () => {
  it("lists before, during and after a hospital stay, and the total days", () => {
    expect(avfsRows(hospitalMonth)).toEqual([
      { dates: "12/01/2026 - 12/10/2026", description: ["Daily care services", "Went to hospital 12/10/2026"], units: "10", rate: "$150.00", amount: "$1,500.00" },
      { dates: "12/11/2026 - 12/14/2026", description: ["Hospitalized - not billed", "Total days hospitalized: 4 days"], units: "4", rate: "$0.00", amount: "$0.00" },
      { dates: "12/15/2026 - 12/31/2026", description: ["Daily care services", "Returned to facility 12/15/2026", "Hospital overnight 12/20/2026 to 12/21/2026"], units: "17", rate: "$150.00", amount: "$2,550.00" },
    ]);
  });
  it("uses a second page when there are more than five lines", async () => {
    const lines = [line("2026-12-01", "2026-12-03", 3), away("2026-12-04", "2026-12-05", 2), line("2026-12-06", "2026-12-10", 5), away("2026-12-11", "2026-12-14", 4),
      line("2026-12-15", "2026-12-20", 6), away("2026-12-21", "2026-12-22", 2), line("2026-12-23", "2026-12-31", 9)];
    const pdf = await fillPayerInvoiceForm({ ...month, lines, hospital_days: 8, billed_days: 23, total: 3450 }, "billing@example.com");
    expect((await PDFDocument.load(pdf)).getPageCount()).toBe(2);
  });
});
