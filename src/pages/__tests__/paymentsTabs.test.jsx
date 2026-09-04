import { describe, it, expect, vi } from "vitest";

// Runs under the `node` environment (no jsdom), same as roleDashboards.test.jsx.
// Payments.jsx's import chain reaches src/lib/utils.js, which reads `window` at
// module load. Install the same minimal DOM stub BEFORE any import — vi.hoisted
// runs ahead of the ESM imports below — so the real page imports headlessly. We
// assert only the pure tab resolver, no rendering.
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

vi.mock("@/lib/app-params", () => ({
  appParams: { appId: "test", token: null, functionsVersion: null, appBaseUrl: "" },
}));

import { resolvePaymentsTab, PAYMENTS_TABS } from "@/pages/Payments";

// The Unreconciled tab is the work surface the standing
// 'paid_without_payment_record_summary' task deep-links to. If ?tab= stops
// resolving, that task silently points at a screen showing something else —
// the exact "nobody noticed" failure the summary alert exists to prevent.
describe("Payments ?tab= deep link", () => {
  it("the summary task's link lands on Unreconciled", () => {
    // The literal string the migration writes into system_alert.action_url.
    const url = new URL("https://sacseniorcarecrm.com/payments?tab=unreconciled");
    expect(resolvePaymentsTab(url.searchParams.get("tab"))).toBe("unreconciled");
  });

  it("Unreconciled is a real tab, not a value the fallback swallows", () => {
    expect(PAYMENTS_TABS).toContain("unreconciled");
  });

  it("every declared tab resolves to itself", () => {
    PAYMENTS_TABS.forEach((t) => expect(resolvePaymentsTab(t)).toBe(t));
  });

  it("falls back to Outstanding rather than rendering nothing", () => {
    // A plain /payments visit, a misspelling, a stale bookmark.
    expect(resolvePaymentsTab(null)).toBe("outstanding");
    expect(resolvePaymentsTab(undefined)).toBe("outstanding");
    expect(resolvePaymentsTab("")).toBe("outstanding");
    expect(resolvePaymentsTab("Unreconciled")).toBe("outstanding");
    expect(resolvePaymentsTab("unreconciled-payouts")).toBe("outstanding");
  });
});
