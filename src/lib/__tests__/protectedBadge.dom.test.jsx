// @vitest-environment jsdom
import React from "react";
import { describe, it, expect } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import { ProtectedBadge } from "@/components/communications/ProtectedEmailToggle";
import { isProtectedConversation } from "@/lib/secureEmail";

describe("Protected badge on an email", () => {
  it("says Protected", () => expect(renderToStaticMarkup(<ProtectedBadge />)).toContain("Protected"));
  it("is for an email that used a secure address, sent or received", () => {
    expect(isProtectedConversation([{ from_email: "x@example.test", to_email: "residentservices@secure.sacseniorcarecrm.com" }])).toBe(true);
    expect(isProtectedConversation([{ from_email: "residentservices@secure.sacseniorcarecrm.com", to_email: "x@example.test" }])).toBe(true);
    expect(isProtectedConversation([{ from_email: "x@example.test", to_email: "residentservices@inbox.sacseniorcarecrm.com" }])).toBe(false);
  });
  it("is drawn per message on the email card", () => {
    const src = fs.readFileSync("src/components/communications/GHLThreadPanel.jsx", "utf8");
    expect(src).toContain("isProtectedConversation([msg]) && <ProtectedBadge />");
  });
});
