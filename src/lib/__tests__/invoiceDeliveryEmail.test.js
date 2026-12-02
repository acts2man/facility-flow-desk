// TKT-01054: "Manually add the billing email to invoices".
//
// An invoice created with no payer email lands in manual_delivery_required, and
// InvoiceDeliveryActions offers "Send Now" only once delivery_email is set - but
// nothing could set it. The only routes were voiding and re-creating the
// invoice, or marking it manually delivered and emailing it by hand.
//
// The rule these tests pin: this is a DELIVERY change, never a billing one.
import { describe, it, expect } from "vitest";
import {
  EMAIL_EDITABLE_STATUSES, getDeliveryEmailEditState, validateDeliveryEmail,
  buildDeliveryEmailUpdate, buildDeliveryEmailFieldChanges, isSameDeliveryEmail,
} from "../invoiceDeliveryEmail.js";

const invoice = (o = {}) => ({ id: "inv-1", delivery_status: "manual_delivery_required", delivery_email: null, ...o });

describe("when an address can be set", () => {
  it.each(EMAIL_EDITABLE_STATUSES)("allows it in %s", (delivery_status) => {
    expect(getDeliveryEmailEditState(invoice({ delivery_status }), null).editable).toBe(true);
  });

  it("refuses a portal-only payer, because that is deliberate payer configuration", () => {
    const state = getDeliveryEmailEditState(invoice(), { requires_manual_portal_upload: true });
    expect(state.editable).toBe(false);
    expect(state.reason).toMatch(/portal/i);
  });

  it("refuses a void invoice", () => {
    for (const v of [{ is_void: true }, { voided_at: "2026-01-01" }, { status: "void" }]) {
      expect(getDeliveryEmailEditState(invoice(v), null).editable, JSON.stringify(v)).toBe(false);
    }
  });

  // An allow-list, so a delivery_status added later defaults to NOT editable.
  it.each(["sent", "queued", "sending", "portal_required", "portal_uploaded", "manual_delivered", "something_invented_later"])(
    "refuses %s", (delivery_status) => {
      expect(getDeliveryEmailEditState(invoice({ delivery_status }), null).editable).toBe(false);
    });

  it("reports the address already on the invoice", () => {
    expect(getDeliveryEmailEditState(invoice({ delivery_email: "  Billing@Example.COM " }), null).current)
      .toBe("billing@example.com");
  });
});

describe("validation", () => {
  it("accepts a real address and normalises it", () => {
    expect(validateDeliveryEmail("  Billing@Example.COM ")).toMatchObject({ ok: true, email: "billing@example.com" });
  });
  it.each([["", /Enter an email/], ["   ", /Enter an email/], ["not-an-email", /does not look like/], ["a@b", /does not look like/]])(
    "refuses %j", (value, re) => {
      const r = validateDeliveryEmail(value);
      expect(r.ok).toBe(false);
      expect(r.error).toMatch(re);
    });
  it("refuses an absurdly long address", () => {
    expect(validateDeliveryEmail(`${"a".repeat(250)}@example.com`).ok).toBe(false);
  });
});

describe("the update payload cannot carry a billing field", () => {
  it("writes the address and the stamps, and nothing else", () => {
    const at = new Date("2026-12-02T18:30:00Z");
    const payload = buildDeliveryEmailUpdate(" Billing@Example.com ", "me@care.test", at);
    expect(Object.keys(payload).sort()).toEqual(["delivery_email", "last_edited_at", "last_edited_by_email"]);
    expect(payload.delivery_email).toBe("billing@example.com");
    expect(payload.last_edited_at).toBe(at.toISOString());
  });

  // The guarantee this feature rests on: a delivery change is not a billing change.
  it("never contains a money, schedule, status or payer field", () => {
    const payload = buildDeliveryEmailUpdate("a@b.test", "me@care.test");
    for (const field of ["total", "subtotal", "balance", "amount", "amount_due", "status", "invoice_number",
      "period_start", "period_end", "due_date", "rate_amount", "payer_alias_id", "resident_id", "facility_id",
      "payments_applied", "credits_applied", "write_offs_applied", "delivery_status"]) {
      expect(payload, field).not.toHaveProperty(field);
    }
  });

  it("refuses to build a payload from an invalid address", () => {
    expect(() => buildDeliveryEmailUpdate("nope", "me@care.test")).toThrow(/does not look like/);
  });
});

describe("audit and no-op detection", () => {
  it("records old and new for the register", () => {
    expect(buildDeliveryEmailFieldChanges("Old@Example.com", " new@example.com "))
      .toEqual({ delivery_email: { old: "old@example.com", new: "new@example.com" } });
    expect(buildDeliveryEmailFieldChanges(null, "new@example.com").delivery_email.old).toBeNull();
  });

  it("spots a save that would change nothing, including by case and spacing", () => {
    expect(isSameDeliveryEmail("a@b.test", " A@B.TEST ")).toBe(true);
    expect(isSameDeliveryEmail(null, "")).toBe(true);
    expect(isSameDeliveryEmail("a@b.test", "c@d.test")).toBe(false);
  });
});
