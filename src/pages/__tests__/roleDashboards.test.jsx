import { describe, it, expect, vi } from "vitest";

// This suite runs under the `node` environment (no jsdom). The landing
// dispatcher's import chain (Dashboard.jsx → its dashboard components → shared
// libs like app-params.js and utils.js) reads `window`/`document` at module
// load. Install a minimal DOM stub BEFORE any import is evaluated — vi.hoisted
// runs ahead of the ESM imports below — so the real page + components import
// headlessly. We assert only the static role→component mapping, no runtime.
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
  win.top = win; // utils.js: isIframe = window.self !== window.top → false
  globalThis.window = win;
  globalThis.document = { addEventListener() {}, removeEventListener() {}, querySelector: () => null, createElement: () => ({ style: {} }) };
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
});

// app-params.js resolves its values from URL/query/storage at module load;
// none of that exists headless. Replace it with a static payload so the client
// modules that consume `appParams` import cleanly.
vi.mock("@/lib/app-params", () => ({
  appParams: { appId: "test", token: null, functionsVersion: null, appBaseUrl: "" },
}));

import { ROLE_DASHBOARDS } from "@/pages/Dashboard";
import HomeAdminDashboard from "@/components/dashboard/HomeAdminDashboard";
import HomeDirectorDashboard from "@/components/dashboard/HomeDirectorDashboard";
import CaregiverPortal from "@/pages/CaregiverPortal";

// Guards the wiring done in feat/wire-home-role-dashboards: the two dedicated
// home-role dashboard components must be the ones the landing dispatcher renders
// for their roles. Previously home_admin fell back to CaregiverPortal and
// home_director was omitted entirely (rendering the generic command center).
describe("ROLE_DASHBOARDS home-role wiring", () => {
  it("home_admin resolves to HomeAdminDashboard", () => {
    expect(ROLE_DASHBOARDS.home_admin).toBe(HomeAdminDashboard);
  });

  it("home_director resolves to HomeDirectorDashboard", () => {
    expect(ROLE_DASHBOARDS.home_director).toBe(HomeDirectorDashboard);
  });

  it("home_admin is no longer the caregiver portal", () => {
    expect(ROLE_DASHBOARDS.home_admin).not.toBe(CaregiverPortal);
  });

  it("caregiver roles still resolve to CaregiverPortal (unchanged)", () => {
    expect(ROLE_DASHBOARDS.caregiver).toBe(CaregiverPortal);
    expect(ROLE_DASHBOARDS.care_home_staff).toBe(CaregiverPortal);
    expect(ROLE_DASHBOARDS.care_home_admin).toBe(CaregiverPortal);
  });
});
