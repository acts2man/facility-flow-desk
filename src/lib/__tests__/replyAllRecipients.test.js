import { describe, it, expect } from "vitest";
import { buildReplyAllRecipients, splitAddressList } from "../replyAllRecipients.js";

const OWN = [
  "billing@sacseniorcarecrm.com",
  "billing@inbox.sacseniorcarecrm.com",
  "troy@reputationguardians.net",
];

describe("buildReplyAllRecipients", () => {
  it("outbound source (the mimi@cyberfrost.com thread shape): reuses its To and CC", () => {
    // Stored values of message 79d9fde2 (2026-10-31 2:29 PM PT).
    const src = {
      direction: "outbound",
      from_email: "billing@sacseniorcarecrm.com",
      to_email: "mimi@cyberfrost.com",
      cc_email: "jose.aranda23@gmail.com",
    };
    expect(buildReplyAllRecipients(src, OWN)).toEqual({
      to: ["mimi@cyberfrost.com"],
      cc: ["jose.aranda23@gmail.com"],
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
      from_email: "mimi@cyberfrost.com",
      to_email: "billing@inbox.sacseniorcarecrm.com, partner@x.com",
      cc_email: "billing@sacseniorcarecrm.com, mari.robertson@edcgov.us",
    };
    expect(buildReplyAllRecipients(src, OWN)).toEqual({
      to: ["mimi@cyberfrost.com", "partner@x.com"],
      cc: ["mari.robertson@edcgov.us"],
    });
  });

  it("removes duplicates case-insensitively, and To wins over CC", () => {
    const src = {
      direction: "inbound",
      from_email: "Mimi@CyberFrost.com",
      to_email: "mimi@cyberfrost.com; b@x.com",
      cc_email: "B@X.com, c@x.com, c@x.com",
    };
    expect(buildReplyAllRecipients(src, OWN)).toEqual({
      to: ["Mimi@CyberFrost.com", "b@x.com"],
      cc: ["c@x.com"],
    });
  });

  it("tolerates 'Name <addr>' entries and empty input", () => {
    expect(splitAddressList("Mimi <mimi@cyberfrost.com>, ,x@y.com")).toEqual(["mimi@cyberfrost.com", "x@y.com"]);
    expect(buildReplyAllRecipients(null, OWN)).toEqual({ to: [], cc: [] });
    expect(buildReplyAllRecipients({ direction: "inbound" }, OWN)).toEqual({ to: [], cc: [] });
  });
});
