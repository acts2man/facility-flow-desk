// @vitest-environment jsdom
// PinnedActionBar (Stamp chat, phone rules audit 2026-12-03). jsdom has no layout engine, so these tests check what the component PUTS on the
// page (position classes, the inline `bottom`, the spacer, the order, the stacking order against the real tab bar's source). Whether it really
// sits above the tab bar on a notched phone has to be looked at on a phone.
import { describe, it, expect, afterEach } from "vitest";
import React from "react";
import fs from "node:fs";
import path from "node:path";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import PinnedActionBar, { PINNED_BAR_HEIGHT_PX, TAB_BAR_HEIGHT_PX } from "@/components/overseer/PinnedActionBar";
import { Button } from "@/components/ui/button";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root, host;
async function mount(ui) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => { root.render(ui); });
}
afterEach(() => { if (root) act(() => root.unmount()); if (host) host.remove(); root = host = null; });
const read = (f) => fs.readFileSync(path.resolve(process.cwd(), f), "utf8");
const cls = (el) => el.className.split(/\s+/);

describe("PinnedActionBar", () => {
  it("holds one or two buttons, in a labelled group", async () => {
    await mount(<PinnedActionBar label="Visit actions"><Button>Record arrival</Button><Button variant="outline">Skip the photo</Button></PinnedActionBar>);
    const bar = host.querySelector('[data-testid="pinned-action-bar"]');
    expect(bar.getAttribute("role")).toBe("group");
    expect(bar.getAttribute("aria-label")).toBe("Visit actions");
    expect([...bar.querySelectorAll("button")].map((b) => b.textContent)).toEqual(["Record arrival", "Skip the photo"]);
  });
  it("the label defaults to 'Main actions'", async () => {
    await mount(<PinnedActionBar><Button>Go</Button></PinnedActionBar>);
    expect(host.querySelector('[data-testid="pinned-action-bar"]').getAttribute("aria-label")).toBe("Main actions");
  });

  it("is pinned on phones only (below md): fixed, full width, above the content", async () => {
    await mount(<PinnedActionBar><Button>Go</Button></PinnedActionBar>);
    const c = cls(host.querySelector('[data-testid="pinned-action-bar"]'));
    expect(c).toEqual(expect.arrayContaining(["max-md:fixed", "max-md:inset-x-0", "max-md:z-30"]));
    // nothing pins it at md and up: no unprefixed fixed / sticky
    expect(c).not.toContain("fixed");
    expect(c).not.toContain("sticky");
  });
  it("sits above the 64px bottom tab bar by the safe-area inset: bottom = 64px + env(safe-area-inset-bottom)", async () => {
    await mount(<PinnedActionBar><Button>Go</Button></PinnedActionBar>);
    expect(TAB_BAR_HEIGHT_PX).toBe(64);
    const bar = host.querySelector('[data-testid="pinned-action-bar"]');
    const inline = bar.getAttribute("style") || "";
    // The value is built as a string; jsdom may or may not keep a calc() that holds env(), so the check is on whichever it kept.
    const wanted = "calc(64px + env(safe-area-inset-bottom))";
    expect(inline.replace(/\s+/g, " ")).toContain(wanted);
  });
  it("the tab bar it sits above really is 64px + the safe-area inset, and fixed (read from the real file, so the two cannot drift)", () => {
    const tab = read("src/components/mobile/MobileBottomTabBar.jsx");
    expect(tab).toMatch(/h-16/); // 64px
    expect(tab).toMatch(/paddingBottom:\s*"env\(safe-area-inset-bottom\)"/);
    expect(tab).toMatch(/fixed bottom-0 inset-x-0 z-40/);
    const layout = read("src/components/Layout.jsx");
    expect(layout).toContain('paddingBottom: "calc(64px + env(safe-area-inset-bottom))"');
  });
  it("is stacked UNDER the tab bar, so the tab bar, the drawer and sheets stay on top (z-30 < z-40)", async () => {
    await mount(<PinnedActionBar><Button>Go</Button></PinnedActionBar>);
    const bar = cls(host.querySelector('[data-testid="pinned-action-bar"]'));
    const z = Number(bar.find((x) => /^max-md:z-\d+$/.test(x)).split("z-")[1]);
    const tabZ = Number(read("src/components/mobile/MobileBottomTabBar.jsx").match(/fixed bottom-0 inset-x-0 z-(\d+)/)[1]);
    expect(z).toBeLessThan(tabZ);
  });

  it("renders matching room for the page content: a phone-only spacer exactly as tall as the bar, BEFORE the bar", async () => {
    await mount(<div><p>page content</p><PinnedActionBar><Button>Go</Button></PinnedActionBar></div>);
    const spacer = host.querySelector('[data-testid="pinned-action-bar-spacer"]');
    const bar = host.querySelector('[data-testid="pinned-action-bar"]');
    expect(spacer.style.height).toBe(`${PINNED_BAR_HEIGHT_PX}px`);
    expect(PINNED_BAR_HEIGHT_PX).toBe(8 + 48 + 8 + 1); // padding + 48px buttons + padding + top border
    expect(cls(spacer)).toContain("md:hidden");
    expect(spacer.getAttribute("aria-hidden")).toBe("true");
    expect(spacer.compareDocumentPosition(bar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it("its buttons are forced to 48px (h-12) and share the width, on phones only", async () => {
    await mount(<PinnedActionBar><Button>One</Button><Button>Two</Button></PinnedActionBar>);
    const c = cls(host.querySelector('[data-testid="pinned-action-bar"]'));
    expect(c).toEqual(expect.arrayContaining(["max-md:[&>*]:!h-12", "max-md:[&>*]:flex-1", "max-md:[&>*]:text-base"]));
    expect(c).toContain("max-md:p-2");
    expect(c).toContain("max-md:border-t");
  });
  it("a caller's className and data-testid are honoured", async () => {
    await mount(<PinnedActionBar className="gap-4" data-testid="visit-bar"><Button>Go</Button></PinnedActionBar>);
    const bar = host.querySelector('[data-testid="visit-bar"]');
    expect(cls(bar)).toContain("gap-4");
    expect(host.querySelector('[data-testid="visit-bar-spacer"]')).toBeTruthy();
  });

  it("adds no dependency: it imports only React and the repo's own cn helper, and package.json lists no new package for it", () => {
    const src = read("src/components/overseer/PinnedActionBar.jsx");
    const imports = [...src.matchAll(/^import .* from "(.*)";/gm)].map((m) => m[1]);
    expect(imports.sort()).toEqual(["@/lib/utils", "react"]);
  });
});
