import { describe, it, expect } from "vitest";
import { buildReplyAllRecipients, splitAddressList } from "../replyAllRecipients.js";

const OWN = [
  "billing@sacseniorcarecrm.com",
  "billing@inbox.sacseniorcarecrm.com",
  "troy@reputationguardians.net",
];

describe("buildReplyAllRecipients", () => {
  it("outbound source (the contact@x.test thread shape): reuses its To and CC", () => {
    // Stored values of message 79d9fde2 (2026-10-31 2:29 PM PT).
    const src = {
      direction: "outbound",
      from_email: "billing@sacseniorcarecrm.com",
      to_email: "contact@x.test",
      cc_email: "agent@x.test",
    };
    expect(buildReplyAllRecipients(src, OWN)).toEqual({
      to: ["contact@x.test"],
      cc: ["agent@x.test"],
    });
  });

  it("outbound source: never puts our own sending address back in To", () => {
    const src = {
      direction: "outbound",
      from_email: "someone@sacseniorcarecrm.com",
      to_email: "a@x.com, someone@sacseniorcarecrm.com",
      cc_email: "billing@inbox.sacseniorcarecrm.com",
    };
    expect(buildReplyAllRecipients(src, OWN)).toEqual({ to: ["a@x.com"], cc: [] });
  });

  it("inbound source: To = sender + original To, CC = original CC, minus our mailbox", () => {
    const src = {
      direction: "inbound",
      from_email: "contact@x.test",
      to_email: "billing@inbox.sacseniorcarecrm.com, partner@x.com",
      cc_email: "billing@sacseniorcarecrm.com, mari.robertson@edcgov.us",
    };
    expect(buildReplyAllRecipients(src, OWN)).toEqual({
      to: ["contact@x.test", "partner@x.com"],
      cc: ["mari.robertson@edcgov.us"],
    });
  });

  it("removes duplicates case-insensitively, and To wins over CC", () => {
    const src = {
      direction: "inbound",
      from_email: "Contact@X.test",
      to_email: "contact@x.test; b@x.com",
      cc_email: "B@X.com, c@x.com, c@x.com",
    };
    expect(buildReplyAllRecipients(src, OWN)).toEqual({
      to: ["Contact@X.test", "b@x.com"],
      cc: ["c@x.com"],
    });
  });

  it("tolerates 'Name <addr>' entries and empty input", () => {
    expect(splitAddressList("Mimi <contact@x.test>, ,x@y.com")).toEqual(["contact@x.test", "x@y.com"]);
    expect(buildReplyAllRecipients(null, OWN)).toEqual({ to: [], cc: [] });
    expect(buildReplyAllRecipients({ direction: "inbound" }, OWN)).toEqual({ to: [], cc: [] });
  });
});
