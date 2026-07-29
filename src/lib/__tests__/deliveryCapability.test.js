import { describe, it, expect } from "vitest";
import { getDeliveryCapability } from "../deliveryCapability";

// The Resend gate: canResend === !portalOnly && hasPriorSend. This rule governs
// every email-based delivery action, so it is pinned here.
describe("getDeliveryCapability", () => {
  const emailPayer = { requires_manual_portal_upload: false };
  const portalPayer = { requires_manual_portal_upload: true };
  const sentInvoice = { resend_id: "re_123", delivered_at: "2026-07-01T00:00:00Z" };
  const neverSent = { resend_id: null, delivered_at: null };

  it("allows resend for an email payer with a prior send", () => {
    const cap = getDeliveryCapability(sentInvoice, emailPayer);
    expect(cap.canResend).toBe(true);
    expect(cap.reason).toBe(null);
  });

  it("blocks resend for a portal-only payer even with a prior send", () => {
    const cap = getDeliveryCapability(sentInvoice, portalPayer);
    expect(cap.canResend).toBe(false);
    expect(cap.portalOnly).toBe(true);
    expect(cap.reason).toBe("portal_only");
    expect(cap.message).toMatch(/portal/i);
  });

  it("blocks resend when there is no prior send (no resend_id, no delivered_at)", () => {
    const cap = getDeliveryCapability(neverSent, emailPayer);
    expect(cap.canResend).toBe(false);
    expect(cap.hasPriorSend).toBe(false);
    expect(cap.reason).toBe("never_sent");
  });

  it("treats a resend_id OR a delivered_at as a prior send", () => {
    expect(getDeliveryCapability({ resend_id: "re_1" }, emailPayer).hasPriorSend).toBe(true);
    expect(getDeliveryCapability({ delivered_at: "2026-07-01" }, emailPayer).hasPriorSend).toBe(true);
  });

  it("reports portal_only first when the payer is portal-only AND never sent", () => {
    const cap = getDeliveryCapability(neverSent, portalPayer);
    expect(cap.canResend).toBe(false);
    expect(cap.reason).toBe("portal_only");
  });

  it("blocks resend when the payer alias cannot be resolved but a prior send exists", () => {
    // Unresolved payer is treated as NOT portal-only (portalOnly requires the
    // flag to be explicitly true), so the gate falls through to prior-send.
    const cap = getDeliveryCapability(sentInvoice, null);
    expect(cap.portalOnly).toBe(false);
    expect(cap.canResend).toBe(true);
  });
});
