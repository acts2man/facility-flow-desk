import { describe, it, expect } from "vitest";
import { buildQuotedHtml, formatQuoteDate } from "../replyQuote.js";

// Supabase/PostgREST returns timestamptz as "...+00:00". The old code added a
// "Z" to that ("...+00:00Z"), which made every quote header read
// "On Invalid Date, <sender> wrote:".
const SUPABASE_TS = "2026-11-05T16:24:11.576445+00:00"; // 8:24 AM PT
const EXPECTED = "Nov 5, 2026, 8:24 AM";

const msg = (created_date) => ({
  from_name: "Jane Sender",
  from_email: "jane@example.com",
  to_email: "billing@inbox.sacseniorcarecrm.com",
  subject: "Invoice question",
  body_html: "<p>Hello</p>",
  created_date,
});

describe("formatQuoteDate", () => {
  it("parses Supabase '+00:00' timestamps", () => {
    expect(formatQuoteDate(SUPABASE_TS)).toBe(EXPECTED);
    expect(formatQuoteDate("2026-11-05T16:24:11+00:00")).toBe(EXPECTED);
  });

  it("still parses 'Z' and zone-less (UTC) timestamps", () => {
    expect(formatQuoteDate("2026-11-05T16:24:11.576445Z")).toBe(EXPECTED);
    expect(formatQuoteDate("2026-11-05T16:24:11.576445")).toBe(EXPECTED);
  });

  it("honours a non-UTC offset", () => {
    expect(formatQuoteDate("2026-11-05T08:24:11-08:00")).toBe(EXPECTED);
  });

  it("returns '' for missing or unparseable values, never 'Invalid Date'", () => {
    for (const v of [undefined, null, "", "   ", "not a date", "2026-11-05T16:24:11+00:00Z", 12345]) {
      expect(formatQuoteDate(v)).toBe("");
    }
  });
});

describe("buildQuotedHtml date header", () => {
  it("reply header shows the Pacific date for a Supabase timestamp", () => {
    const html = buildQuotedHtml(msg(SUPABASE_TS));
    expect(html).toContain(`On ${EXPECTED}, Jane Sender wrote:`);
    expect(html).not.toContain("Invalid Date");
  });

  it("forward header shows the Pacific date for a Supabase timestamp", () => {
    const html = buildQuotedHtml(msg(SUPABASE_TS), { forwarding: true });
    expect(html).toContain(`Date: ${EXPECTED}<br>`);
    expect(html).not.toContain("Invalid Date");
  });

  it("reply header drops the date when it can't be parsed", () => {
    for (const v of [undefined, "garbage"]) {
      const html = buildQuotedHtml(msg(v));
      expect(html).toContain(">Jane Sender wrote:</p>");
      expect(html).not.toContain("On ");
      expect(html).not.toContain("Invalid Date");
    }
  });

  it("forward header omits the Date line when it can't be parsed", () => {
    const html = buildQuotedHtml(msg("garbage"), { forwarding: true });
    expect(html).not.toContain("Date:");
    expect(html).not.toContain("Invalid Date");
    expect(html).toContain("Subject: Invoice question<br>");
  });
});
