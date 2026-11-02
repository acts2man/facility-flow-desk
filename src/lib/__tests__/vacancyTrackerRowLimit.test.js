// Vacancy Tracker 1,000-row limit. Supabase hands back at most 1,000 rows per
// request; the tracker used to read billing_profile / bed / assignment / room /
// resident with a single `.list()`, so everything past row 1,000 was dropped
// (a placed resident whose profile was row 1,001+ showed as a grey "No Billing
// Profile" box). The tracker now reads every row (src/lib/vacancyTrackerData.js)
// under its own query keys. This file proves:
//   1. a 2,345-row stub (Supabase-style 1,000 cap) reaches the tracker in full,
//      desktop and mobile, rendered from the real fetchers;
//   2. saves that invalidate the shared keys still refresh the tracker's keys;
//   3. the shared keys other pages use are untouched.
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter, Routes, Route } from "react-router-dom";
import { QueryClient, QueryClientProvider, QueryObserver } from "@tanstack/react-query";

const N = 2345;
const CAP = 1000; // what PostgREST returns per request, at most
const FACILITY_ID = "fac-1";
const pad = (i) => String(i).padStart(4, "0");

// One main home; resident i lives in bed i of room i and has one ACTIVE
// billing profile. With every row present, nobody is grey.
const TABLES = {
  Facility: [{ id: FACILITY_ID, name: "#1 Test Home", facility_type: "main", is_active: true }],
  Room: Array.from({ length: N }, (_, i) => ({ id: `room-${pad(i)}`, facility_id: FACILITY_ID, name: `Room ${pad(i)}`, room_number: pad(i), room_type: "private", is_active: true })),
  Bed: Array.from({ length: N }, (_, i) => ({ id: `bed-${pad(i)}`, room_id: `room-${pad(i)}`, name: "A", bed_label: "A", status: "occupied" })),
  Assignment: Array.from({ length: N }, (_, i) => ({ id: `asg-${pad(i)}`, bed_id: `bed-${pad(i)}`, resident_id: `res-${pad(i)}`, status: "active" })),
  Resident: Array.from({ length: N }, (_, i) => ({ id: `res-${pad(i)}`, first_name: `Zed${pad(i)}`, last_name: "Row", status: "active" })),
  BillingProfile: Array.from({ length: N }, (_, i) => ({ id: `bp-${pad(i)}`, resident_id: `res-${pad(i)}`, status: "active", payer_type: "Private" })),
};

// Supabase-adapter stand-in: list(sort, limit, offset) / filter(q, sort, limit,
// offset) with the 1,000-row cap applied to EVERY request, like PostgREST.
const calls = [];
function stubEntity(name) {
  const rows = () => TABLES[name] || [];
  const page = (limit, offset) => {
    const start = typeof offset === "number" ? offset : 0;
    const size = Math.min(typeof limit === "number" ? limit : CAP, CAP);
    return rows().slice(start, start + size);
  };
  return {
    list: vi.fn(async (sort, limit, offset) => { calls.push([name, "list", limit, offset]); return page(limit, offset); }),
    filter: vi.fn(async (_q, _sort, limit, offset) => { calls.push([name, "filter", limit, offset]); return name in TABLES ? page(limit, offset) : []; }),
    get: vi.fn(async (id) => rows().find((r) => r.id === id) || null),
  };
}
const entities = new Proxy({}, { get: (t, name) => (t[name] ??= stubEntity(name)) });

vi.mock("@/api/base44Client", () => ({ base44: { entities } }));
vi.mock("@/lib/utils", () => ({ cn: (...a) => a.filter(Boolean).join(" "), isIframe: false }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({}) }));
vi.mock("@/contexts/MobileTitleContext", () => ({ useMobileTitle: () => {} }));
vi.mock("@/components/mobile/PullToRefresh", () => ({ default: ({ children }) => React.createElement("div", null, children) }));
vi.mock("@/components/mobile/occupancy/ReserveBedSheet", () => ({ default: () => null }));

// MobileFacilityDetail.jsx relies on the automatic JSX runtime (no React
// import); this vitest config compiles JSX the classic way.
globalThis.React = React;

const {
  TRACKER_QUERY_KEYS,
  fetchTrackerAssignments, fetchTrackerBeds, fetchTrackerBillingProfiles, fetchTrackerResidents, fetchTrackerRooms,
} = await import("@/lib/vacancyTrackerData");
const { default: Occupancy } = await import("@/pages/Occupancy");
const { default: MobileFacilityDetail } = await import("@/pages/MobileFacilityDetail");

const root = path.resolve(__dirname, "../../..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

const FETCHERS = {
  billingProfiles: [fetchTrackerBillingProfiles, "BillingProfile"],
  beds: [fetchTrackerBeds, "Bed"],
  assignments: [fetchTrackerAssignments, "Assignment"],
  rooms: [fetchTrackerRooms, "Room"],
  residents: [fetchTrackerResidents, "Resident"],
};

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });

// Fill the tracker's own keys through the REAL fetchers, plus the reads this
// change leaves alone (facility, holds, alerts, flags, aliases, leads).
async function primedClient({ capBillingProfiles = false } = {}) {
  const qc = newClient();
  for (const [k, [fn]] of Object.entries(FETCHERS)) {
    const queryFn = k === "billingProfiles" && capBillingProfiles ? () => entities.BillingProfile.list() : fn;
    await qc.fetchQuery({ queryKey: TRACKER_QUERY_KEYS[k], queryFn });
  }
  qc.setQueryData(["facilities"], TABLES.Facility);
  qc.setQueryData(["facility", FACILITY_ID], TABLES.Facility[0]);
  for (const key of [["all-active-holds"], ["all-resident-alerts"], ["all-resident-health-flags"], ["payer-aliases"], ["leads", "tentative-holds"]]) {
    qc.setQueryData(key, []);
  }
  return qc;
}

const renderDesktop = (qc) => renderToStaticMarkup(
  React.createElement(QueryClientProvider, { client: qc },
    React.createElement(MemoryRouter, null, React.createElement(Occupancy))));

const renderMobile = (qc) => renderToStaticMarkup(
  React.createElement(QueryClientProvider, { client: qc },
    React.createElement(MemoryRouter, { initialEntries: [`/m/occupancy/${FACILITY_ID}`] },
      React.createElement(Routes, null,
        React.createElement(Route, { path: "/m/occupancy/:id", element: React.createElement(MobileFacilityDetail) })))));

const namesIn = (html) => new Set(html.match(/Zed\d{4}/g) || []);
const count = (html, s) => html.split(s).length - 1;
// The big Total / Occupied / Vacant numbers in the desktop summary card.
const summaryNumber = (html, label) => {
  const m = html.match(new RegExp(`(\\d+)</p><p class="text-xs text-muted-foreground">${label}</p>`));
  return m ? Number(m[1]) : null;
};

beforeEach(() => { calls.length = 0; });

describe("the stub really caps at 1,000 (so the test can catch the bug)", () => {
  it("a bare .list() returns 1,000 of 2,345", async () => {
    expect((await entities.BillingProfile.list()).length).toBe(CAP);
    expect((await entities.BillingProfile.list("", 5000)).length).toBe(CAP);
  });
});

describe("2,345-row stub: every row reaches the tracker", () => {
  for (const [k, [fn, entity]] of Object.entries(FETCHERS)) {
    it(`${entity}: all ${N} rows, no duplicates, paged in 1,000s`, async () => {
      const rows = await fn();
      expect(rows.length).toBe(N);
      expect(new Set(rows.map((r) => r.id)).size).toBe(N);
      const pages = calls.filter(([n]) => n === entity);
      expect(pages.map(([, , limit, offset]) => [limit, offset])).toEqual([[1000, 0], [1000, 1000], [1000, 2000]]);
      expect(k in TRACKER_QUERY_KEYS).toBe(true);
    });
  }

  it("desktop tracker: all 2,345 residents shown, Total/Occupied = 2,345, no grey box", async () => {
    const html = renderDesktop(await primedClient());
    expect(namesIn(html).size).toBe(N);
    expect(summaryNumber(html, "Total Beds")).toBe(N);
    expect(summaryNumber(html, "Occupied")).toBe(N);
    expect(count(html, "No Billing Profile")).toBe(0);
  });

  it("control: with billing profiles capped at 1,000, the same board shows 1,345 grey boxes", async () => {
    const html = renderDesktop(await primedClient({ capBillingProfiles: true }));
    expect(count(html, "No Billing Profile")).toBe(N - CAP);
    // Grey is colour/label only: the counts do not move.
    expect(summaryNumber(html, "Occupied")).toBe(N);
    expect(summaryNumber(html, "Total Beds")).toBe(N);
  });

  it("mobile home detail: all 2,345 beds and residents, 2,345 occupied, no grey box", async () => {
    const html = renderMobile(await primedClient());
    expect(namesIn(html).size).toBe(N);
    expect(html).toContain(`${N} occupied · 0 reserved · ${N} total`);
    expect(count(html, "(billing_review)")).toBe(0);
  });

  it("mobile control: capped billing profiles show 1,345 grey beds", async () => {
    const html = renderMobile(await primedClient({ capBillingProfiles: true }));
    expect(count(html, "(billing_review)")).toBe(N - CAP);
    expect(html).toContain(`${N} occupied · 0 reserved · ${N} total`);
  });
});

describe("saves still refresh the tracker", () => {
  // The exact invalidations the app's save paths run today.
  const SAVE_INVALIDATIONS = [
    ["BillingProfileSection / ChangePayerDialog save", ["all-billing-profiles"], "billingProfiles"],
    ["bed save (Assignments, ReserveBedSheet, ...)", ["all-beds"], "beds"],
    ["assignment save (Assignments, TransferDialog, ...)", ["assignments"], "assignments"],
    ["ChangeRoomTypeDialog save", ["all-rooms"], "rooms"],
    ["resident save (ResidentDetail, ...)", ["residents"], "residents"],
    ["resident save (Residents, BackfillPlanning, Assignments)", ["residents", "all"], "residents"],
  ];

  for (const [who, invalidatedKey, trackerKey] of SAVE_INVALIDATIONS) {
    it(`${who}: invalidating ${JSON.stringify(invalidatedKey)} refetches ${JSON.stringify(TRACKER_QUERY_KEYS[trackerKey])}`, async () => {
      const qc = newClient();
      let fetches = 0;
      const [fn] = FETCHERS[trackerKey];
      const observer = new QueryObserver(qc, { queryKey: TRACKER_QUERY_KEYS[trackerKey], queryFn: async () => { fetches++; return fn(); } });
      const unsubscribe = observer.subscribe(() => {});
      await vi.waitFor(() => expect(observer.getCurrentResult().status).toBe("success"));
      expect(fetches).toBe(1);

      await qc.invalidateQueries({ queryKey: ["something-else"] });
      expect(fetches).toBe(1); // control: unrelated keys do not touch it

      await qc.invalidateQueries({ queryKey: invalidatedKey });
      expect(fetches).toBe(2);
      expect(qc.getQueryData(TRACKER_QUERY_KEYS[trackerKey]).length).toBe(N);
      unsubscribe();
    });
  }

  it("billing-profile save code still invalidates the shared prefix (not exact)", () => {
    for (const f of ["src/components/billing/BillingProfileSection.jsx", "src/components/billing/ChangePayerDialog.jsx"]) {
      expect(read(f)).toMatch(/invalidateQueries\(\{ queryKey: \["all-billing-profiles"\] \}\)/);
    }
    expect(read("src/components/vacancy/ChangeRoomTypeDialog.jsx")).toMatch(/invalidateQueries\(\{ queryKey: \["all-rooms"\] \}\)/);
  });

  it("each tracker key sits under the shared key, so prefix invalidation reaches it", () => {
    expect(TRACKER_QUERY_KEYS).toEqual({
      billingProfiles: ["all-billing-profiles", "complete"],
      beds: ["all-beds", "complete"],
      assignments: ["assignments", "complete"],
      rooms: ["all-rooms", "complete"],
      residents: ["residents", "all", "complete"],
    });
  });
});

describe("the tracker pages use the complete reads; shared keys untouched", () => {
  const desktop = read("src/pages/Occupancy.jsx");
  const mobile = read("src/pages/MobileFacilityDetail.jsx");
  const snapshot = read("src/components/vacancy/ResidentSnapshot.jsx");

  it("desktop and mobile read all five tables through TRACKER_QUERY_KEYS", () => {
    for (const src of [desktop, mobile]) {
      for (const k of Object.keys(TRACKER_QUERY_KEYS)) {
        expect(src).toContain(`TRACKER_QUERY_KEYS.${k}`);
      }
      expect(src).not.toMatch(/entities\.(BillingProfile|Bed|Assignment|Room|Resident)\.list\(/);
      // No useQuery read on a shared key (invalidations of them are fine).
      expect(src).not.toMatch(/queryKey: \["(all-billing-profiles|all-beds|assignments|all-rooms|residents)"(, "all")?\],\s*queryFn/);
    }
  });

  it("Resident Snapshot tab reads billing profiles the same complete way", () => {
    expect(snapshot).toContain("TRACKER_QUERY_KEYS.billingProfiles");
    expect(snapshot).not.toMatch(/BillingProfile\.list\(/);
  });

  it("other pages' shared keys are unchanged (e.g. the shared occupancy hook)", () => {
    const hook = read("src/hooks/useOccupancyData.js");
    expect(hook).toContain('queryKey: ["all-beds"]');
    expect(hook).toContain('queryKey: ["all-rooms"]');
    expect(hook).toContain('queryKey: ["assignments"]');
  });
});
