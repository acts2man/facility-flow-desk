// Resident Snapshot open beds. The Snapshot tab shows each main home's open
// beds as red cards (room, bed, Male/Female/Private room), using the tracker's
// own isBookableOpening() on the same complete reads, plus a Show filter:
// All homes / Homes with Vacancies / Vacancies Only. This file proves:
//   1. red cards appear, ordered by room then bed, with the room-type label,
//      and are not links;
//   2. Homes with Vacancies hides full homes;
//   3. Vacancies Only shows only red cards and ignores the payer chip;
//   4. payer chip / search rules for red cards;
//   5. "Residents Placed" is unchanged by any of it;
//   6. the Snapshot's red-card count equals the Business Vacancy Tracker's
//      Vacant number on the same data.
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Home 1 "Alder": two residents, open beds in rooms 2, 10 (numeric order) and
// room 1 bed B, plus empty beds that are NOT openings (caregiver room, inactive
// room, room with no type, bed not vacant).
// Home 2 "Birch": full (one resident, no open bed).
// Home 3 "Cedar": no residents, two open beds.
// Home 9: bed-lease home with an empty bed (never shown, never counted).
const room = (id, facility_id, room_number, room_type, status = "active") => ({ id, facility_id, room_number, room_type, status });
const bed = (id, room_id, bed_label, status) => ({ id, room_id, bed_label, status });

const TABLES = {
  Facility: [
    { id: "f1", name: "#1 Alder House", home_number: 1, facility_type: "main" },
    { id: "f2", name: "#2 Birch House", home_number: 2, facility_type: "main" },
    { id: "f3", name: "#3 Cedar House", home_number: 3, facility_type: "main" },
    { id: "f9", name: "#9 Lease Home", home_number: 9, facility_type: "bed_lease" },
  ],
  Room: [
    room("r1", "f1", "1", "shared_male"),
    room("r2", "f1", "2", "private"),
    room("r10", "f1", "10", "shared_female"),
    room("rcg", "f1", "11", "caregiver"),
    room("rin", "f1", "12", "private", "inactive"),
    room("rnull", "f1", "13", null),
    room("r21", "f2", "1", "private"),
    room("r31", "f3", "1", "shared_female"),
    room("r91", "f9", "1", "private"),
  ],
  Bed: [
    bed("b1a", "r1", "A", "occupied"),
    bed("b1b", "r1", "B", "vacant"),
    bed("b2a", "r2", "A", "vacant"),
    bed("b10a", "r10", "A", "occupied"),
    bed("b10b", "r10", "B", "vacant"),
    bed("bcg", "rcg", "A", "vacant"),
    bed("bin", "rin", "A", "vacant"),
    bed("bnull", "rnull", "A", "vacant"),
    bed("b21", "r21", "A", "occupied"),
    bed("b31a", "r31", "A", "vacant"),
    bed("b31b", "r31", "B", "vacant"),
    bed("b91", "r91", "A", "vacant"),
  ],
  Assignment: [
    { id: "a1", bed_id: "b1a", resident_id: "res1", status: "active" },
    { id: "a2", bed_id: "b10a", resident_id: "res2", status: "active" },
    { id: "a3", bed_id: "b21", resident_id: "res3", status: "active" },
    { id: "a4", bed_id: "b2a", resident_id: "res4", status: "ended" },
  ],
  Resident: [
    { id: "res1", first_name: "Ann", last_name: "Ames", gender: "male" },
    { id: "res2", first_name: "Bea", last_name: "Banks", gender: "female" },
    { id: "res3", first_name: "Cal", last_name: "Cole", gender: "male" },
    { id: "res4", first_name: "Dee", last_name: "Dunn", gender: "female" },
  ],
  BillingProfile: [
    { id: "bp1", resident_id: "res1", status: "active", payer_type: "Private" },
    { id: "bp2", resident_id: "res2", status: "active", payer_type: "ILS" },
    { id: "bp3", resident_id: "res3", status: "active", payer_type: "Private" },
  ],
};

const rows = (name) => TABLES[name] || [];
const page = (limit, offset) => (name) => rows(name).slice(offset || 0, (offset || 0) + Math.min(limit ?? 1000, 1000));
const entities = new Proxy({}, {
  get: (t, name) => (t[name] ??= {
    list: vi.fn(async (_s, limit, offset) => page(limit, offset)(name)),
    filter: vi.fn(async (_q, _s, limit, offset) => page(limit, offset)(name)),
    get: vi.fn(async (id) => rows(name).find((r) => r.id === id) || null),
  }),
});

vi.mock("@/api/base44Client", () => ({ base44: { entities } }));
vi.mock("@/lib/utils", () => ({ cn: (...a) => a.filter(Boolean).join(" "), isIframe: false }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({}) }));

const { TRACKER_QUERY_KEYS, fetchTrackerAssignments, fetchTrackerBeds, fetchTrackerBillingProfiles, fetchTrackerResidents, fetchTrackerRooms } =
  await import("@/lib/vacancyTrackerData");
const { vacantBedsByFacility, countVacantBeds } = await import("@/lib/snapshotVacancies");
const { countBookableOpenings } = await import("@/lib/bookableOpenings");
const { default: ResidentSnapshot } = await import("@/components/vacancy/ResidentSnapshot");
const { default: Occupancy } = await import("@/pages/Occupancy");

// One client, filled through the REAL complete fetchers, shared by both tabs.
async function primedClient() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  const pairs = [
    ["rooms", fetchTrackerRooms], ["beds", fetchTrackerBeds], ["assignments", fetchTrackerAssignments],
    ["residents", fetchTrackerResidents], ["billingProfiles", fetchTrackerBillingProfiles],
  ];
  for (const [k, fn] of pairs) await qc.fetchQuery({ queryKey: TRACKER_QUERY_KEYS[k], queryFn: fn });
  qc.setQueryData(["facilities"], TABLES.Facility);
  for (const key of [["all-active-holds"], ["all-resident-alerts"], ["all-resident-health-flags"], ["payer-aliases"], ["leads", "tentative-holds"]]) {
    qc.setQueryData(key, []);
  }
  return qc;
}
const qc = await primedClient();

const wrap = (el) => renderToStaticMarkup(
  React.createElement(QueryClientProvider, { client: qc }, React.createElement(MemoryRouter, null, el)));
const snapshot = (props = {}) => wrap(React.createElement(ResidentSnapshot, props));

// Split the Snapshot into home cards: { name, html }.
function homes(html) {
  return html.split('<div class="fac"').slice(1).map((h) => ({ name: (h.match(/<div class="fn">([^<]*)</) || [])[1], html: h }));
}
const vacantCards = (html) => (html.match(/<div class="bed vacant"[^>]*>[\s\S]*?<\/span><\/div><\/div>/g) || []);
const vacantText = (html) => vacantCards(html).map((c) =>
  `${(c.match(/<div class="vt-nm">([^<]*)</) || [])[1]} | ${(c.match(/<span class="py">([^<]*)</) || [])[1]}`);
// Resident name links; search wraps the match in <mark>, so strip tags.
const residentNames = (html) => (html.match(/class="vt-nm" href="\/residents\/[^"]+">[\s\S]*?<\/a>/g) || [])
  .map((s) => s.replace(/^[^>]*>/, "").replace(/<[^>]+>/g, ""));
const placed = (html) => Number((html.match(/<div class="n">(\d+)<\/div><div class="l">Residents Placed</) || [])[1]);

describe("red open-bed cards", () => {
  const html = snapshot();
  const byName = Object.fromEntries(homes(html).map((h) => [h.name, h.html]));

  it("each home lists its open beds in room, then bed order, with the room-type label", () => {
    expect(vacantText(byName["Alder House"])).toEqual([
      "Room 1 · Bed B | Male room",
      "Room 2 · Bed A | Private room",
      "Room 10 · Bed B | Female room",
    ]);
    expect(vacantText(byName["Cedar House"])).toEqual([
      "Room 1 · Bed A | Female room",
      "Room 1 · Bed B | Female room",
    ]);
    expect(vacantCards(byName["Birch House"])).toHaveLength(0);
  });

  it("caregiver, inactive and untyped rooms and the bed-lease home show no red card", () => {
    expect(html).not.toContain("Room 11");
    expect(html).not.toContain("Room 12");
    expect(html).not.toContain("Room 13");
    expect(html).not.toContain("Lease Home");
  });

  it("red cards are not links", () => {
    for (const c of vacantCards(html)) {
      expect(c).not.toMatch(/<a\b/);
      expect(c).not.toMatch(/href=/);
    }
  });

  it("a home with open beds and no residents still appears with just its red cards", () => {
    expect(residentNames(byName["Cedar House"])).toEqual([]);
    expect(vacantCards(byName["Cedar House"])).toHaveLength(2);
  });

  it("All homes is the default and keeps the full home", () => {
    expect(Object.keys(byName)).toEqual(["Alder House", "Birch House", "Cedar House"]);
    expect(residentNames(byName["Birch House"])).toEqual(["Cal Cole"]);
  });
});

describe("Show filter", () => {
  it("Homes with Vacancies hides full homes", () => {
    const hs = homes(snapshot({ initialView: "with_vacancies" }));
    expect(hs.map((h) => h.name)).toEqual(["Alder House", "Cedar House"]);
    expect(residentNames(hs[0].html)).toEqual(["Ann Ames", "Bea Banks"]);
    expect(vacantCards(hs[0].html)).toHaveLength(3);
  });

  it("Vacancies Only shows only red cards", () => {
    const html = snapshot({ initialView: "vacancies_only" });
    expect(residentNames(html)).toEqual([]);
    expect(homes(html).map((h) => h.name)).toEqual(["Alder House", "Cedar House"]);
    expect(vacantCards(html)).toHaveLength(5);
  });

  it("Vacancies Only greys out and ignores the payer chips", () => {
    const html = snapshot({ initialView: "vacancies_only", initialPayer: "ILS" });
    expect(html).toMatch(/<div class="filters off" aria-disabled="true">/);
    expect(vacantCards(html)).toHaveLength(5);
    expect(residentNames(html)).toEqual([]);
  });

  it("payer chips are live in the other views", () => {
    expect(snapshot()).not.toContain('class="filters off"');
    expect(snapshot({ initialView: "with_vacancies" })).not.toContain('class="filters off"');
  });
});

describe("payer chip and search", () => {
  it("a payer chip other than All hides red cards", () => {
    const html = snapshot({ initialPayer: "ILS" });
    expect(vacantCards(html)).toHaveLength(0);
    expect(residentNames(html)).toEqual(["Bea Banks"]);
    expect(homes(html).map((h) => h.name)).toEqual(["Alder House"]);
  });

  it("search on a resident's name shows no red cards", () => {
    const html = snapshot({ initialQuery: "ann" });
    expect(residentNames(html)).toEqual(["Ann Ames"]);
    expect(vacantCards(html)).toHaveLength(0);
  });

  it("search on a home's name shows that home's red cards", () => {
    const html = snapshot({ initialQuery: "cedar" });
    expect(homes(html).map((h) => h.name)).toEqual(["Cedar House"]);
    expect(vacantCards(html)).toHaveLength(2);
  });

  it("search with nothing matching shows the empty state", () => {
    expect(snapshot({ initialQuery: "zzz" })).toContain("No matches");
  });
});

describe("Residents Placed is unchanged", () => {
  it("counts placed residents only, in every view and filter", () => {
    // res4's assignment is ended, so 3 placed. Open beds never add to it.
    for (const props of [{}, { initialView: "with_vacancies" }, { initialView: "vacancies_only" }, { initialPayer: "ILS" }, { initialQuery: "cedar" }]) {
      expect(placed(snapshot(props))).toBe(3);
    }
  });

  it("resident rows are the same as before: name links, payer label, Shared flag", () => {
    const alder = homes(snapshot())[0].html;
    expect(alder).toContain('href="/residents/res1"');
    expect(alder).toMatch(/Ann Ames<\/a><div class="vt-chips"><span class="flag soft">Shared<\/span><span class="py">Private Pay<\/span>/);
    expect(alder).toMatch(/<div class="occ">2\/8<\/div>/);
  });
});

describe("Snapshot vacancy count = Business Vacancy Tracker Vacant", () => {
  const trackerVacant = (() => {
    const html = wrap(React.createElement(Occupancy));
    const m = html.match(/(\d+)<\/p><p class="text-xs text-muted-foreground">Vacant<\/p>/);
    return m ? Number(m[1]) : null;
  })();

  it("rendered red cards equal the tracker's rendered Vacant number", () => {
    expect(trackerVacant).toBe(5);
    expect(vacantCards(snapshot())).toHaveLength(trackerVacant);
  });

  it("helper total equals countBookableOpenings over the tracker's main-home scope", () => {
    const main = TABLES.Facility.filter((f) => f.facility_type === "main");
    const mainIds = new Set(main.map((f) => f.id));
    const mainRooms = TABLES.Room.filter((r) => mainIds.has(r.facility_id));
    const mainRoomIds = new Set(mainRooms.map((r) => r.id));
    const mainBeds = TABLES.Bed.filter((b) => mainRoomIds.has(b.room_id));
    const roomById = new Map(mainRooms.map((r) => [r.id, r]));
    expect(countVacantBeds(vacantBedsByFacility(main, TABLES.Room, TABLES.Bed))).toBe(countBookableOpenings(mainBeds, roomById));
  });
});

describe("source guards", () => {
  const src = fs.readFileSync(path.resolve(__dirname, "../../components/vacancy/ResidentSnapshot.jsx"), "utf8");
  const lib = fs.readFileSync(path.resolve(__dirname, "../snapshotVacancies.js"), "utf8");

  it("Snapshot reads beds, rooms, assignments and residents through the tracker's complete reads", () => {
    for (const k of ["rooms", "beds", "assignments", "residents", "billingProfiles"]) {
      expect(src).toContain(`TRACKER_QUERY_KEYS.${k}`);
    }
    expect(src).not.toContain("useOccupancyData");
    expect(src).not.toMatch(/\.(Bed|Room|Assignment|Resident)\.(list|filter)\(/);
  });

  it("open beds use isBookableOpening and roomTypeLabel, no local copy of the rule", () => {
    expect(lib).toMatch(/import \{ isBookableOpening \} from "@\/lib\/bookableOpenings"/);
    expect(lib).toMatch(/import \{ roomTypeLabel \} from "@\/lib\/roomType"/);
    expect(lib).not.toMatch(/status\s*===\s*["']vacant["']/);
  });

  it("no tentative holds on this tab", () => {
    expect(src).not.toMatch(/tentative/i);
  });
});
