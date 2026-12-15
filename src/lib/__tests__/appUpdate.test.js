import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { entryScriptFromHtml, normalizeEntry, isNewerBuild, fetchServedEntry } from "@/lib/appUpdate";

const html = (src) => `<!doctype html><html><head><script type="module" crossorigin src="${src}"></script></head><body></body></html>`;

describe("app update check", () => {
  it("reads the hashed entry script from index.html", () => {
    expect(entryScriptFromHtml(html("/assets/index-AbC123.js"))).toBe("/assets/index-AbC123.js");
    expect(entryScriptFromHtml(html("https://sacseniorcarecrm.com/assets/index-9.js"))).toBe("/assets/index-9.js");
  });
  it("ignores pages with no hashed entry (dev server, error page)", () => {
    expect(entryScriptFromHtml(html("/src/main.jsx"))).toBeNull();
    expect(entryScriptFromHtml("not html")).toBeNull();
    expect(entryScriptFromHtml(null)).toBeNull();
  });
  it("only calls a build newer when both are known and differ", () => {
    expect(isNewerBuild("/assets/index-a.js", "/assets/index-b.js")).toBe(true);
    expect(isNewerBuild("/assets/index-a.js", "/assets/index-a.js")).toBe(false);
    expect(isNewerBuild("/assets/index-a.js", null)).toBe(false);
    expect(isNewerBuild(null, "/assets/index-b.js")).toBe(false);
    expect(normalizeEntry("/assets/x.js?v=1")).toBe("/assets/x.js");
  });
  it("fetches index.html without cache and survives failures", async () => {
    let seen;
    const ok = async (url, opts) => { seen = { url, opts }; return { ok: true, text: async () => html("/assets/index-new.js") }; };
    expect(await fetchServedEntry(ok)).toBe("/assets/index-new.js");
    expect(seen.opts.cache).toBe("no-store");
    expect(await fetchServedEntry(async () => ({ ok: false }))).toBeNull();
    expect(await fetchServedEntry(async () => { throw new Error("offline"); })).toBeNull();
  });
  it("Netlify headers keep the app shell uncached and build files cacheable", () => {
    const h = readFileSync("public/_headers", "utf8");
    expect(h).toMatch(/\/index\.html\n\s+Cache-Control: no-cache/);
    expect(h).toMatch(/\/sw\.js\n\s+Cache-Control: no-cache, no-store/);
    expect(h).toMatch(/\/assets\/\*\n\s+Cache-Control: public, max-age=31536000, immutable/);
  });
});
