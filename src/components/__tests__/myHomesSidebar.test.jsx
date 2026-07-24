import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";

// REGRESSION TEST for the home_director login crash:
//   ReferenceError: MY_HOMES_SEARCH_THRESHOLD is not defined
// The desktop "My Homes" sidebar group renders a search box when a user has
// more than 8 homes; a home_director has ~47, so the crash fired every login.
// Root cause: Layout.jsx referenced MY_HOMES_SEARCH_THRESHOLD (and
// filterFacilitiesByName) in its render path without importing them from
// @/lib/myHomesNav. The pre-existing tests only exercised pure helpers, so a
// used-but-not-imported identifier in the JSX render path shipped undetected.
//
// This test actually MOUNTS the real MyHomesNavGroup (server-rendered — no DOM
// needed) so any undefined identifier in its render path throws here.
//
// Layout.jsx has a heavy import chain that reads window/localStorage at module
// load and pulls in the Supabase-backed client (SDK network probe). Stub the
// browser globals before imports (vi.hoisted runs first) and mock app-params +
// base44Client so the module imports headlessly and cleanly.
vi.hoisted(() => {
  const win = {
    location: { href: "http://localhost/", search: "", pathname: "/", assign() {}, replace() {} },
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    addEventListener() {},
    removeEventListener() {},
    atob: globalThis.atob,
    btoa: globalThis.btoa,
  };
  win.self = win;
  win.top = win;
  globalThis.window = win;
  globalThis.document = { addEventListener() {}, removeEventListener() {}, querySelector: () => null, createElement: () => ({ style: {} }) };
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  globalThis.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
});

vi.mock("@/lib/app-params", () => ({
  appParams: { appId: "test", token: null, functionsVersion: null, appBaseUrl: "" },
}));
vi.mock("@/api/base44Client", () => ({
  base44: {
    entities: { Facility: { list: () => Promise.resolve([]) } },
    auth: { me: () => Promise.resolve({}) },
  },
}));

import { MyHomesNavGroup } from "@/components/Layout.jsx";

function makeFacilities(n) {
  return Array.from({ length: n }, (_, i) => ({ id: `f${i + 1}`, name: `Home ${i + 1}`, status: "active" }));
}

function render(props) {
  return renderToStaticMarkup(
    <MyHomesNavGroup
      myFacilities={props.myFacilities}
      activeFacilityId={props.activeFacilityId ?? null}
      urlFacilityId={props.urlFacilityId ?? null}
      onSelect={() => {}}
      onNavigate={() => {}}
    />
  );
}

describe("MyHomesNavGroup — desktop sidebar render (home_director crash regression)", () => {
  it("renders WITHOUT throwing for a home_director with 47 homes", () => {
    const facilities = makeFacilities(47);
    let html;
    expect(() => { html = render({ myFacilities: facilities }); }).not.toThrow();
    // Search box appears above the 8-home threshold (the exact line that read
    // the previously-unimported MY_HOMES_SEARCH_THRESHOLD).
    expect(html).toContain("Filter homes");
    // Homes are listed (filterFacilitiesByName ran without throwing).
    expect(html).toContain("Home 1");
    expect(html).toContain("Home 47");
  });

  it("renders WITHOUT throwing for 2 homes and shows no search box (below threshold)", () => {
    const facilities = makeFacilities(2);
    let html;
    expect(() => { html = render({ myFacilities: facilities }); }).not.toThrow();
    expect(html).not.toContain("Filter homes");
    expect(html).toContain("Home 1");
    expect(html).toContain("Home 2");
  });

  it("highlights the active home without throwing", () => {
    const facilities = makeFacilities(3);
    let html;
    expect(() => { html = render({ myFacilities: facilities, activeFacilityId: "f2" }); }).not.toThrow();
    expect(html).toContain("Home 2");
  });
});
