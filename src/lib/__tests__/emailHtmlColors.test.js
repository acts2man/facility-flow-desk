import { describe, it, expect } from "vitest";
import {
  sanitizeOutgoingEmailHtml,
  stripThemeForegroundColor,
  relativeLuminance,
} from "@/lib/emailHtmlColors";

// Real stored bodies (communication_message.body_html), copied from live on 2026-11-11.
// 033dd874-d5e7-43e7-b8d8-6194fc62da2d "Payments sent to your account by mistake" (excerpt, unchanged)
const MSG_033DD874 =
  '<div><div><span style="color: hsl(var(--foreground)); font-size: 0.875rem;">Hi Emi,</span></div><div><br></div>' +
  "<div>That's <b>$1,490.00 </b>in total.</div>" +
  '<div><span style="color: hsl(var(--foreground)); font-size: 0.875rem;"><br></span></div>' +
  '<div><br><span style="color: hsl(var(--foreground)); font-size: 0.875rem;">Thank you,</span></div></div>' +
  '<div class="comms-signature"><div>Abundant Peace</div></div>';

// 54738fd4-b441-41fb-8e18-3123d4b5275e "Payout Ledger" (the --tw-* run is trimmed to a few real entries; the tail is verbatim)
const TW =
  "--tw-border-spacing-x: 0; --tw-ring-offset-color: #fff; --tw-ring-color: rgb(59 130 246 / .5); --tw-ring-offset-shadow: 0 0 #0000; " +
  "--tw-backdrop-blur: ; border-color: rgb(35, 41, 57); outline-color: rgba(230, 183, 101, 0.5);";
const MSG_54738FD4 =
  `<div><div style="${TW} color: rgb(244, 246, 250);">Hello,</div>` +
  `<div style="${TW} color: rgb(244, 246, 250);">Attached is your most recent payout ledger.</div></div>` +
  `<div style="${TW} color: rgb(244, 246, 250);"><br></div><div class="comms-signature"><div>Thank you,</div><div>Abounding Peace</div></div>`;

describe("relativeLuminance", () => {
  it("rates the stored ledger colour as near-white and the dark border colour as dark", () => {
    expect(relativeLuminance("rgb(244, 246, 250)")).toBeGreaterThan(0.8);
    expect(relativeLuminance("rgb(35, 41, 57)")).toBeLessThan(0.1);
    expect(relativeLuminance("hsl(var(--foreground))")).toBeNull();
  });
});

describe("sanitizeOutgoingEmailHtml, real message 033dd874", () => {
  const out = sanitizeOutgoingEmailHtml(MSG_033DD874);
  it("removes every color: hsl(var(--foreground))", () => {
    expect(out).not.toMatch(/var\(--/);
    expect(out).not.toMatch(/[^-]color:/);
  });
  it("keeps font-size, text, bold, signature class", () => {
    expect(out).toContain('<span style="font-size: 0.875rem;">Hi Emi,</span>');
    expect(out).toContain("<b>$1,490.00 </b>");
    expect(out).toContain('<div class="comms-signature"><div>Abundant Peace</div></div>');
  });
});

describe("sanitizeOutgoingEmailHtml, real message 54738fd4 (Payout Ledger)", () => {
  const out = sanitizeOutgoingEmailHtml(MSG_54738FD4);
  it("removes the near-white text colour", () => {
    expect(out).not.toContain("rgb(244, 246, 250)");
  });
  it("keeps the other declarations, including border-color/outline-color and --tw-* variables", () => {
    expect(out).toContain("border-color: rgb(35, 41, 57)");
    expect(out).toContain("outline-color: rgba(230, 183, 101, 0.5)");
    expect(out).toContain("--tw-ring-color: rgb(59 130 246 / .5)");
    expect(out).toContain("--tw-ring-offset-color: #fff");
  });
  it("keeps the text and structure", () => {
    expect(out).toContain("Attached is your most recent payout ledger.");
    expect(out).toContain('<div class="comms-signature"><div>Thank you,</div><div>Abounding Peace</div></div>');
  });
});

describe("sanitizeOutgoingEmailHtml, rules", () => {
  it("keeps near-white text when the same element has a dark background", () => {
    const html = '<div style="background-color: #111827; color: #ffffff;">x</div>';
    expect(sanitizeOutgoingEmailHtml(html)).toBe(html);
    const bg = '<td bgcolor="#000000" style="color: white">x</td>';
    expect(sanitizeOutgoingEmailHtml(bg)).toBe(bg);
    const grad = '<div style="background: linear-gradient(#000, #123); color: #fff">x</div>';
    expect(sanitizeOutgoingEmailHtml(grad)).toBe(grad);
  });
  it("a dark background on a PARENT does not protect the child", () => {
    const html = '<div style="background:#000"><span style="color:#fff">x</span></div>';
    expect(sanitizeOutgoingEmailHtml(html)).toBe('<div style="background:#000"><span>x</span></div>');
  });
  it("a light background does not protect near-white text", () => {
    expect(sanitizeOutgoingEmailHtml('<p style="background-color:#fff;color:#fff;margin:0">x</p>'))
      .toBe('<p style="background-color:#fff; margin:0;">x</p>');
  });
  it("removes var(--...) colours in any spelling, but not background-color:var()", () => {
    expect(sanitizeOutgoingEmailHtml('<p style="color:var(--text); margin:0">x</p>')).toBe('<p style="margin:0;">x</p>');
    const bgVar = '<p style="background-color: hsl(var(--card))">x</p>';
    expect(sanitizeOutgoingEmailHtml(bgVar)).toBe(bgVar);
  });
  it("keeps normal and mid-tone colours, byte for byte", () => {
    const html = '<p style="color: #1a1a1a;">a</p><span style="color: rgb(11, 87, 208)">b</span><i style="color:#bbbbbb">c</i>';
    expect(sanitizeOutgoingEmailHtml(html)).toBe(html);
  });
  it("leaves links, images and quoted-attribute content alone", () => {
    const html = '<a href="https://x.test/?a=1&b=2" style="color:#0b57d0">l</a><img src="data:image/png;base64,AAA=" style="max-width:100%">' +
      '<p title="style=&quot;color:#fff&quot;">t</p>';
    expect(sanitizeOutgoingEmailHtml(html)).toBe(html);
  });
  it("drops an emptied style attribute and handles empty/non-string input", () => {
    expect(sanitizeOutgoingEmailHtml('<span style="color: hsl(var(--foreground));">x</span>')).toBe("<span>x</span>");
    expect(sanitizeOutgoingEmailHtml("")).toBe("");
    expect(sanitizeOutgoingEmailHtml(null)).toBe(null);
  });
});

describe("stripThemeForegroundColor (viewer)", () => {
  it("fixes real message 033dd874", () => {
    const out = stripThemeForegroundColor(MSG_033DD874);
    expect(out).not.toContain("hsl(var(--foreground))");
    expect(out).toContain('<span style="font-size: 0.875rem;">Hi Emi,</span>');
  });
  it("touches nothing else: Payout Ledger body is returned unchanged", () => {
    expect(stripThemeForegroundColor(MSG_54738FD4)).toBe(MSG_54738FD4);
  });
  it("leaves other var() colours and a dark-on-dark pair alone", () => {
    const html = '<p style="color: hsl(var(--primary))">a</p><p style="color:#fff;background:#000">b</p>';
    expect(stripThemeForegroundColor(html)).toBe(html);
  });
});
