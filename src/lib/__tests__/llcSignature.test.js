import { describe, it, expect, vi } from "vitest";

vi.mock("@/api/base44Client", () => ({ base44: { entities: {} } }));

import { buildLlcSignatureHtml, resolveLlcSenderIdentity } from "../llcSenders";

describe("buildLlcSignatureHtml (TKT-01051)", () => {
  it("signs off with 'Thank you,' and the LLC display name", () => {
    const identity = resolveLlcSenderIdentity({
      display_name: "Abounding Peace Care Homes",
      from_address: "timesheets@example.com",
      reply_to: "timesheets@example.com",
    });
    expect(buildLlcSignatureHtml(identity)).toBe(
      "<div>Thank you,</div><div>Abounding Peace Care Homes</div>"
    );
  });

  it("escapes HTML in the display name", () => {
    expect(buildLlcSignatureHtml({ fromName: "A & B <Care>" })).toBe(
      "<div>Thank you,</div><div>A &amp; B &lt;Care&gt;</div>"
    );
  });

  it("returns empty when there is no display name", () => {
    expect(buildLlcSignatureHtml(null)).toBe("");
    expect(buildLlcSignatureHtml(resolveLlcSenderIdentity(null))).toBe("");
    expect(buildLlcSignatureHtml({ fromName: "   " })).toBe("");
  });
});
