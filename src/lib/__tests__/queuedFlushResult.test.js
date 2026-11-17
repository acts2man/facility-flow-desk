// Round 6, Item 2: the Stuck Queued Invoices screen must not show a
// { success:false } result as a green "Sent", and the counter must count only
// real successes. Also: the "Send All" bulk action is removed from the screen.
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { classifyFlushResult, countFlushSends } from "@/lib/queuedFlushResult";

describe("classifyFlushResult", () => {
  it("success true -> sent", () => {
    expect(classifyFlushResult({ success: true }).state).toBe("sent");
  });
  it("already_sent -> already (not sent), with the message", () => {
    const r = classifyFlushResult({ success: false, code: "already_sent", error: "Already emailed on Nov 2, 2026 — not sent again." });
    expect(r.state).toBe("already");
    expect(r.msg).toMatch(/already emailed/i);
  });
  it("possibly_sent -> already (not sent)", () => {
    expect(classifyFlushResult({ success: false, code: "possibly_sent", error: "A previous send may have gone out" }).state).toBe("already");
  });
  it("a 422 / parked / 500 (success false, no code) -> failed with the real reason, NOT sent", () => {
    const r = classifyFlushResult({ success: false, error: "no recipient email resolved" });
    expect(r.state).toBe("failed");
    expect(r.msg).toMatch(/no recipient/i);
  });
  it("counter counts only real successes", () => {
    const results = [
      { success: true },
      { success: false, code: "already_sent" },
      { success: false, error: "422" },
      { success: true },
    ];
    expect(countFlushSends(results)).toBe(2);
  });
});

describe("QueuedInvoiceFlush no longer offers Send All", () => {
  const src = readFileSync(new URL("../../components/invoice/QueuedInvoiceFlush.jsx", import.meta.url), "utf8");
  it("has the one-at-a-time instruction", () => {
    expect(src).toMatch(/one at a time/i);
  });
  it("has no Send All action or bulk sender", () => {
    expect(src).not.toMatch(/Send All/);
    expect(src).not.toMatch(/sendAll/);
  });
});
