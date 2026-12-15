// @vitest-environment jsdom
// Care-home Facility Licensing and Facility Information (2026-12-15): live data instead of the retired ComplianceTask
// table; the old Weekly Walkthrough tab is no longer offered anywhere (its file stays, nothing deleted).
import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import fs from "node:fs";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const calls = vi.hoisted(() => ({ lic: [], task: [] }));
const role = vi.hoisted(() => ({ value: "executive_director" }));

vi.mock("@/lib/dateLA", () => ({ todayLA: () => "2026-12-15", laDateOf: (t) => String(t).slice(0, 10) }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ functionalRole: role.value }) }));
vi.mock("@/lib/licensingItemsData", () => ({
  listItemSummariesForFacility: async (id) => { calls.lic.push(id); return [
    { id: "l1", nickname: "Home 16 annual", kind: "annual_visit", stage: "scheduled", next_deadline_date: "2026-12-20" },
    { id: "l2", nickname: "Old appeal", kind: "appeal", stage: "decided", resolved_on: "2026-11-01" },
    { id: "l3", nickname: "Late POC", kind: "enforcement", stage: "preparing", next_deadline_date: "2026-12-01" },
  ]; },
}));
vi.mock("@/lib/careHomeTasksApi", () => ({
  loadHomeTasks: async (id) => { calls.task.push(id); return [
    { id: "t1", title: "Fix gate", status: "pending", attachments: ["https://x/care-home-files/care-home/t1/1-0.jpg"] },
  ]; },
}));
vi.mock("@/lib/facilityDocumentsData", async (orig) => ({ ...(await orig()), listFacilityDocuments: async () => [] }));
vi.mock("@/components/ui/StorageLink", () => ({ default: ({ children }) => <a>{children}</a> }));

import FacilityLicensingTab from "@/components/carehome/FacilityLicensingTab";
import FacilityInformationTab from "@/components/carehome/FacilityInformationTab";

let root, host;
const wait = (ms) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
async function mount(el) {
  host = document.createElement("div"); document.body.appendChild(host);
  root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => { root.render(<QueryClientProvider client={qc}><MemoryRouter>{el}</MemoryRouter></QueryClientProvider>); });
  await wait(80);
}
afterEach(async () => {
  if (root) await act(async () => { root.unmount(); });
  if (host) host.remove(); root = host = null;
  calls.lic.length = 0; calls.task.length = 0; role.value = "executive_director";
});
const HOME = { id: "ch1", facility_id: "fac-16" };
const text = () => document.body.textContent;

describe("Facility Licensing", () => {
  it("lists this home's open licensing items, linked to the item", async () => {
    await mount(<FacilityLicensingTab careHome={HOME} />);
    expect(calls.lic).toEqual(["fac-16"]);
    expect(text()).toContain("Home 16 annual");
    expect(text()).toContain("Late POC");
    expect(text()).not.toContain("Old appeal");
    expect(document.querySelector('a[href="/licensing/l1"]')).not.toBeNull();
  });
  it("a seat outside Licensing makes no request", async () => {
    role.value = "caregiver";
    await mount(<FacilityLicensingTab careHome={HOME} />);
    expect(calls.lic).toHaveLength(0);
  });
});

describe("Facility Information", () => {
  it("lists files attached to this home's live tasks", async () => {
    await mount(<FacilityInformationTab careHome={HOME} />);
    expect(calls.task).toEqual(["fac-16"]);
    expect(text()).toContain("Attached to this home's tasks");
    expect(text()).toContain("Fix gate");
  });
});

describe("no old table, old walkthrough not offered", () => {
  it("neither tab reads ComplianceTask or CareHomeFile", () => {
    for (const f of ["FacilityLicensingTab", "FacilityInformationTab"]) {
      expect(fs.readFileSync(`src/components/carehome/${f}.jsx`, "utf8")).not.toMatch(/entities\.ComplianceTask|CareHomeFile\./);
    }
  });
  it("the caregiver portal no longer mounts the old Weekly Walkthrough tab", () => {
    const src = fs.readFileSync("src/pages/CaregiverPortal.jsx", "utf8");
    expect(src).not.toMatch(/WeeklyWalkthroughTab/);
    expect(fs.existsSync("src/components/carehome/WeeklyWalkthroughTab.jsx")).toBe(true);
  });
});
