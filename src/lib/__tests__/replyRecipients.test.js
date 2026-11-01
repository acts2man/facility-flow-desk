import { describe, it, expect } from "vitest";
import {
  buildReplyRecipients,
  buildReplySubject,
  pickReplySource,
  buildReplyAllRecipients,
} from "../replyAllRecipients.js";
import { buildQuotedHtml } from "../replyQuote.js";

const OWN = [
  "billing@sacseniorcarecrm.com",
  "billing@inbox.sacseniorcarecrm.com",
  "troy@reputationguardians.net",
];

// Stored values of thread 55707ea8 ("Welcome Duyen Vo!"), read from
// communication_message on 2026-11-01. Every message is outbound. Body is a
// short excerpt of the stored body_text of the 2:29 PM message.
const THREAD_SUBJECT = "Welcome Duyen Vo!";
const MESSAGES = [
  {
    id: "112b680d", direction: "outbound", channel: "email",
    from_email: "billing@sacseniorcarecrm.com", from_name: "Billing Department",
    to_email: "mimi@cyberfrost.com", cc_email: null,
    subject: "Welcome Duyen Vo!", created_date: "2026-10-30T22:16:34.570727Z",
  },
  {
    id: "5fce1220", direction: "outbound", channel: "email",
    from_email: "billing@sacseniorcarecrm.com", from_name: "Billing Department",
    to_email: "mimi@cyberfrost.com", cc_email: "jose.aranda23@gmail.com",
    subject: "Re: Welcome Duyen Vo!", created_date: "2026-10-31T21:22:54.361555Z",
  },
  {
    id: "79d9fde2", direction: "outbound", channel: "email",
    from_email: "billing@sacseniorcarecrm.com", from_name: "Billing Department",
    to_email: "mimi@cyberfrost.com", cc_email: "jose.aranda23@gmail.com",
    subject: "Re: Welcome Duyen Vo!", created_date: "2026-10-31T21:29:53.80994Z",
    body_text: "Hello Mimi, The invoice was updated to reflect the new move in date of 10/31/26",
    body_html: null,
  },
];

describe("plain Reply on the 2:29 PM message (thread we started)", () => {
  const source = pickReplySource(MESSAGES);

  it("answers the latest message (79d9fde2, 2:29 PM)", () => {
    expect(source.id).toBe("79d9fde2");
  });

  it("To = mimi@cyberfrost.com only (no CC, never our own address)", () => {
    expect(buildReplyRecipients(source, OWN)).toEqual(["mimi@cyberfrost.com"]);
  });

  it('subject = "Re: Welcome Duyen Vo!" (no double Re:)', () => {
    expect(buildReplySubject(source, THREAD_SUBJECT)).toBe("Re: Welcome Duyen Vo!");
  });

  it("quotes the original message", () => {
    const html = buildQuotedHtml(source);
    expect(html).toContain("border-left");
    expect(html).toContain("Billing Department wrote:");
    expect(html).toContain("Oct 31, 2026, 2:29 PM");
    expect(html).toContain("Hello Mimi, The invoice was updated");
  });
});

describe("buildReplyRecipients", () => {
  it("inbound latest → the sender only (not the other To / CC)", () => {
    const src = {
      direction: "inbound",
      from_email: "Mimi <mimi@cyberfrost.com>",
      to_email: "billing@inbox.sacseniorcarecrm.com, partner@x.com",
      cc_email: "c@x.com",
    };
    expect(buildReplyRecipients(src, OWN)).toEqual(["mimi@cyberfrost.com"]);
  });

  it("outbound to several people → all of its To, minus us and duplicates", () => {
    const src = {
      direction: "outbound",
      from_email: "someone@sacseniorcarecrm.com",
      to_email: "a@x.com; A@X.com, someone@sacseniorcarecrm.com, billing@inbox.sacseniorcarecrm.com",
      cc_email: "c@x.com",
    };
    expect(buildReplyRecipients(src, OWN)).toEqual(["a@x.com"]);
  });

  it("inbound from our own mailbox (loop) yields nothing rather than replying to ourselves", () => {
    expect(buildReplyRecipients({ direction: "inbound", from_email: "billing@inbox.sacseniorcarecrm.com" }, OWN)).toEqual([]);
  });

  it("empty input", () => {
    expect(buildReplyRecipients(null, OWN)).toEqual([]);
    expect(pickReplySource([])).toBeNull();
  });

  it("picks the latest EMAIL message over a later SMS", () => {
    const msgs = [
      { id: "e1", channel: "email", direction: "inbound" },
      { id: "s1", channel: "sms", direction: "inbound" },
    ];
    expect(pickReplySource(msgs).id).toBe("e1");
  });
});

describe("buildReplySubject", () => {
  it("strips stacked prefixes and falls back to the thread subject", () => {
    expect(buildReplySubject({ subject: "RE: Fwd: re: Hi" })).toBe("Re: Hi");
    expect(buildReplySubject({ subject: "" }, "Thread title")).toBe("Re: Thread title");
    expect(buildReplySubject(null, "")).toBe("Re: (no subject)");
  });
});

describe("Reply All and Forward unchanged on the same thread", () => {
  it("Reply All on 79d9fde2 still gives To mimi, CC jose", () => {
    expect(buildReplyAllRecipients(pickReplySource(MESSAGES), OWN)).toEqual({
      to: ["mimi@cyberfrost.com"],
      cc: ["jose.aranda23@gmail.com"],
    });
  });

  it("Forward quote still carries the forwarded-message header", () => {
    const html = buildQuotedHtml(MESSAGES[2], { forwarding: true });
    expect(html).toContain("---------- Forwarded message ----------");
    expect(html).toContain("To: mimi@cyberfrost.com");
  });
});
