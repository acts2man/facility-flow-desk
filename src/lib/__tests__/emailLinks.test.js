import { describe, it, expect } from "vitest";
import { openEmailLinksInNewTab as f } from "@/lib/emailLinks";

describe("openEmailLinksInNewTab", () => {
  it("adds target and rel to http(s) links", () => {
    expect(f('<a href="https://x.com/a">hi</a>')).toBe('<a href="https://x.com/a" target="_blank" rel="noopener noreferrer">hi</a>');
  });
  it("replaces existing target/rel", () => {
    const out = f('<a target="_self" href="http://x.com" rel="opener">hi</a>');
    expect(out).toContain('target="_blank"');
    expect(out).not.toContain("_self");
    expect(out).not.toContain('rel="opener"');
    expect(out.match(/target=/g)).toHaveLength(1);
  });
  it("leaves mailto, tel, anchors and relative links alone", () => {
    for (const h of ['mailto:a@b.com', 'tel:555', '#top', '/residents/1']) {
      const s = `<a href="${h}">x</a>`;
      expect(f(s)).toBe(s);
    }
  });
  it("handles single quotes, uppercase and empty input", () => {
    expect(f("<A HREF='https://x.com'>x</A>")).toContain('target="_blank"');
    expect(f("")).toBe("");
    expect(f(null)).toBe("");
  });
  it("does not touch other tags", () => {
    expect(f('<abbr title="x">y</abbr><p>z</p>')).toBe('<abbr title="x">y</abbr><p>z</p>');
  });
});
