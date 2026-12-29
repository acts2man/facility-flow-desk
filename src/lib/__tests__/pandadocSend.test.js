import { describe, it, expect } from "vitest";
import { buildCreateData, cleanRecipients, mapStatus, nextStatus, verifyWebhookSignature } from "../../../supabase/functions/_shared/pandadocSend.ts";
import { createHmac } from "node:crypto";

describe("cleanRecipients", () => {
  it("returns signers in signing order whatever order they were typed", () => {
    const r = cleanRecipients({ administrator: { name: "Ann Admin", email: "a@x.org" }, responsible_party: { name: "Jo Rp", email: "j@x.org" } });
    expect(r.ok && r.recipients.map((x) => x.role)).toEqual(["responsible_party", "administrator"]);
  });
  it("refuses nobody, a missing name, a bad email and a shared email", () => {
    expect(cleanRecipients({}).ok).toBe(false);
    expect(cleanRecipients({ resident: { name: "", email: "a@x.org" } }).ok).toBe(false);
    expect(cleanRecipients({ resident: { name: "A B", email: "nope" } }).ok).toBe(false);
    expect(cleanRecipients({ resident: { name: "A B", email: "a@x.org" }, administrator: { name: "C D", email: "A@X.org" } }).ok).toBe(false);
  });
  it("skips a role left completely blank", () => {
    const r = cleanRecipients({ resident: { name: "", email: "" }, administrator: { name: "C D", email: "c@x.org" } });
    expect(r.ok && r.recipients).toHaveLength(1);
  });
});

describe("buildCreateData", () => {
  it("uses PandaDoc role names without underscores and a signing order", () => {
    const d = buildCreateData("Doc", [{ role: "responsible_party", name: "Jo Q Rp", email: "j@x.org" }, { role: "administrator", name: "Ann", email: "a@x.org" }], { k: "v" });
    expect(d.recipients).toEqual([
      { email: "j@x.org", first_name: "Jo", last_name: "Q Rp", role: "responsibleparty", signing_order: 1 },
      { email: "a@x.org", first_name: "Ann", last_name: "", role: "administrator", signing_order: 2 },
    ]);
    expect(d.parse_form_fields).toBe(false);
  });
});

describe("status", () => {
  it("maps PandaDoc statuses and never moves a finished request back", () => {
    expect(mapStatus("document.completed")).toBe("completed");
    expect(mapStatus("document.draft")).toBeNull();
    expect(nextStatus("completed", "viewed")).toBe("completed");
    expect(nextStatus("sent", "viewed")).toBe("viewed");
    expect(nextStatus("sent", null)).toBe("sent");
  });
});

describe("verifyWebhookSignature", () => {
  it("accepts the real HMAC and rejects anything else", async () => {
    const body = '[{"event":"document_state_changed"}]';
    const good = createHmac("sha256", "k1").update(body).digest("hex");
    expect(await verifyWebhookSignature("k1", body, good)).toBe(true);
    expect(await verifyWebhookSignature("k1", body + " ", good)).toBe(false);
    expect(await verifyWebhookSignature("k2", body, good)).toBe(false);
    expect(await verifyWebhookSignature("k1", body, null)).toBe(false);
    expect(await verifyWebhookSignature("", body, good)).toBe(false);
  });
});
