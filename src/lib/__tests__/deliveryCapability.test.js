import { describe, it, expect } from "vitest";
import { getDeliveryCapability, EMAIL_RESENDABLE_STATUSES } from "../deliveryCapability";

// The Resend gate: canResend = !portalOnly && statusAllowsResend && hasPriorSend.
// This rule governs every email-based delivery action, so it is pinned here.
describe("getDeliveryCapability", () => {
  const emailPayer = { requires_manual_portal_upload: false };
  const portalPayer = { requires_manual_portal_upload: true };
  const sentInvoice = { delivery_status: "sent", resend_id: "re_123", delivered_at: "2026-07-01T00:00:00Z" };

  it("allows resend for an email payer, status sent, with a resend_id", () => {
    const cap = getDeliveryCapability(sentInvoice, emailPayer);
    expect(cap.canResend).toBe(true);
    expect(cap.reason).toBe(null);
    expect(cap.message).toBe(null);
  });

  it("blocks a portal-only payer even when status and prior send both qualify", () => {
    const cap = getDeliveryCapability(sentInvoice, portalPayer);
    expect(cap.canResend).toBe(false);
    expect(cap.portalOnly).toBe(true);
    expect(cap.reason).toBe("portal_only");
    expect(cap.message).toMatch(/portal/i);
  });

  it("blocks when there is no resend_id, even if delivered_at is set", () => {
    // Regression: delivered_at is stamped by the portal and manual-delivery
    // paths, so it must NOT count as evidence of an email send.
    const cap = getDeliveryCapability(
      { delivery_status: "sent", resend_id: null, delivered_at: "2026-07-21T17:52:55Z" },
      emailPayer,
    );
    expect(cap.canResend).toBe(false);
    expect(cap.hasPriorSend).toBe(false);
    expect(cap.reason).toBe("never_sent");
  });

  // Status allow-list: only 'sent' qualifies; everything else blocks with
  // reason 'wrong_status' regardless of the payer flag or a stray resend_id.
  const blockedStatuses = [
    "not_sent",
    "queued",
    "sending",
    "failed",
    "portal_required",
    "portal_uploaded",
    "manual_delivery_required",
    "manual_delivered",
  ];
  blockedStatuses.forEach((status) => {
    it(`blocks delivery_status "${status}" with reason wrong_status`, () => {
      const cap = getDeliveryCapability(
        { delivery_status: status, resend_id: "re_stray", delivered_at: "2026-07-01T00:00:00Z" },
        emailPayer,
      );
      expect(cap.canResend).toBe(false);
      expect(cap.statusAllowsResend).toBe(false);
      expect(cap.reason).toBe("wrong_status");
      expect(cap.message).toBeTruthy();
    });
  });

  it("blocks manual_delivered / portal_uploaded — the 89 rows delivered_at used to let through", () => {
    const manual = getDeliveryCapability(
      { delivery_status: "manual_delivered", resend_id: null, delivered_at: "2026-07-20T21:06:20Z" },
      emailPayer,
    );
    const portal = getDeliveryCapability(
      { delivery_status: "portal_uploaded", resend_id: null, delivered_at: "2026-07-21T17:52:55Z" },
      portalPayer,
    );
    expect(manual.canResend).toBe(false);
    expect(portal.canResend).toBe(false);
  });

  it("reports portal_only first, then wrong_status, then never_sent", () => {
    // portal-only + bad status + no prior send → portal_only wins
    expect(getDeliveryCapability({ delivery_status: "not_sent" }, portalPayer).reason).toBe("portal_only");
    // email payer + bad status + no prior send → wrong_status wins
    expect(getDeliveryCapability({ delivery_status: "not_sent" }, emailPayer).reason).toBe("wrong_status");
    // email payer + good status + no prior send → never_sent
    expect(getDeliveryCapability({ delivery_status: "sent" }, emailPayer).reason).toBe("never_sent");
  });

  it("treats an unresolved payer alias as not portal-only", () => {
    const cap = getDeliveryCapability(sentInvoice, null);
    expect(cap.portalOnly).toBe(false);
    expect(cap.canResend).toBe(true);
  });

  it("defaults a missing delivery_status to not_sent (blocked)", () => {
    const cap = getDeliveryCapability({ resend_id: "re_1" }, emailPayer);
    expect(cap.canResend).toBe(false);
    expect(cap.reason).toBe("wrong_status");
  });

  it("keeps the allow-list narrow so new statuses default to blocked", () => {
    expect([...EMAIL_RESENDABLE_STATUSES]).toEqual(["sent"]);
  });
});
