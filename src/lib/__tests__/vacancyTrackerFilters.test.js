// Vacancy Tracker card filters: the "Vacancies Only" dropdown option and the
// clickable colour tiles (src/lib/vacancyTrackerFilters.js + Occupancy.jsx).
// Proves:
//   1. Vacancies Only shows only red cards in bookable rooms; homes without one
//      are hidden; no resident or Tentative cards;
//   2. a tile shows only its own colour's cards, a second click clears it,
//      the selected tile is ringed and the others dimmed;
//   3. tile + dropdowns work together, and "Clear filters" clears the tile;
//   4. the header and per-home Occupied / Vacant / Total / Occupancy numbers
//      are the same with or without any filter.
import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

vi.mock("@/api/base44Client", () => ({ base44: { entities: {} } }));
vi.mock("@/lib/utils", () => ({ cn: (...a) => a.filter(Boolean).join(" "), isIframe: false }));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({}) }));

const { default: Occupancy, LegendTiles } = await import("@/pages/Occupancy");
const { TRACKER_QUERY_KEYS } = await import("@/lib/vacancyTrackerData");
const { HOLD_LEADS_QUERY_KEY } = await import("@/lib/tentativeHoldData");
const F = await import("@/lib/vacancyTrackerFilters");

// Home A ("Alpha"): room A1 (shared_female, active) has an occupied bed (Ann,
// green) and a vacant bed (red, bookable); room A2 is a caregiver room with a
// vacant bed (red, NOT bookable); room A3 has Bea on hold (orange).
// Home B ("Bravo"): room B1 private, fully occupied (Cal, ILS = blue), plus a
// lead's Tentative hold on room B1. Room B2 is an office with a vacant bed.
const FACILITIES = [
  { id: "fA", name: "#1 Alpha", facility_type: "main" },
  { id: "fB", name: "#2 Bravo", facility_type: "main" },
];
const ROOMS = [
  { id: "A1", facility_id: "fA", room_number: "1", room_type: "shared_female", status: "active" },
  { id: "A2", facility_id: "fA", room_number: "2", room_type: "caregiver", status: "active" },
  { id: "A3", facility_id: "fA", room_number: "3", room_type: "shared_female", status: "active" },
  { id: "B1", facility_id: "fB", room_number: "1", room_type: "private", status: "active" },
  { id: "B2", facility_id: "fB", room_number: "2", room_type: "office", status: "active" },
];
const BEDS = [
  { id: "bA1a", room_id: "A1", bed_label: "A", status: "occupied" },
  { id: "bA1b", room_id: "A1", bed_label: "B", status: "vacant" },
  { id: "bA2a", room_id: "A2", bed_label: "A", status: "vacant" },
  { id: "bA3a", room_id: "A3", bed_label: "A", status: "occupied" },
  { id: "bB1a", room_id: "B1", bed_label: "A", status: "occupied" },
  { id: "bB2a", room_id: "B2", bed_label: "A", status: "vacant" },
];
const RESIDENTS = [
  { id: "rAnn", first_name: "Ann", last_name: "Green", sex: "female" },
  { id: "rBea", first_name: "Bea", last_name: "Orange", sex: "female" },
  { id: "rCal", first_name: "Cal", last_name: "Blue", sex: "male" },
];
const ASSIGNMENTS = [
  { id: "as1", bed_id: "bA1a", resident_id: "rAnn", status: "active" },
  { id: "as2", bed_id: "bA3a", resident_id: "rBea", status: "active" },
  { id: "as3", bed_id: "bB1a", resident_id: "rCal", status: "active" },
];
const PROFILES = [
  { id: "p1", resident_id: "rAnn", status: "active", payer_type: "Private", is_primary: true },
  { id: "p2", resident_id: "rBea", status: "active", payer_type: "Private", is_primary: true },
  { id: "p3", resident_id: "rCal", status: "active", payer_type: "ILS", is_primary: true },
];
const HOLDS = [{ id: "rBea-hold", resident_id: "rBea", status: "active" }];
const LEADS = [{ id: "lead1", first_name: "Tia", last_name: "Tentative", status: "new", target_facility_id: "fB", target_room_id: "B1" }];

function client() {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false, staleTime: Infinity } } });
  qc.setQueryData(["facilities"], FACILITIES);
  qc.setQueryData(TRACKER_QUERY_KEYS.rooms, ROOMS);
  qc.setQueryData(TRACKER_QUERY_KEYS.beds, BEDS);
  qc.setQueryData(TRACKER_QUERY_KEYS.assignments, ASSIGNMENTS);
  qc.setQueryData(TRACKER_QUERY_KEYS.residents, RESIDENTS);
  qc.setQueryData(TRACKER_QUERY_KEYS.billingProfiles, PROFILES);
  qc.setQueryData(["all-active-holds"], HOLDS);
  qc.setQueryData(["all-resident-alerts"], []);
  qc.setQueryData(["all-resident-health-flags"], []);
  qc.setQueryData(["payer-aliases"], []);
  qc.setQueryData(HOLD_LEADS_QUERY_KEY, LEADS);
  return qc;
}

const render = (initialFilters) => renderToStaticMarkup(
  React.createElement(QueryClientProvider, { client: client() },
    React.createElement(MemoryRouter, null, React.createElement(Occupancy, { initialFilters }))));

// Bed cards carry "Rm <room> · Bed <bed>"; Tentative cards link to /leads/.
const bedCards = (html) => (html.match(/Rm \d+ · Bed [A-Z]/g) || []);
const homes = (html) => (html.match(/<h3[^>]*>([^<]+)<\/h3>/g) || []).map(h => h.replace(/<[^>]+>/g, ""));
const roomHeaders = (html) => (html.match(/>Room \d+</g) || []).length;
const hasTentative = (html) => html.includes('href="/leads/lead1"');
// Big numbers in the page header and each home header.
const numbers = (html) => [...html.matchAll(/(\d+%?)<\/p><p class="text-(?:xs text-muted-foreground|slate-400 text-xs)">([A-Za-z -]+)<\/p>/g)].map(m => `${m[2]}=${m[1]}`);
const pctFull = (html) => html.match(/\d+% Full/g) || [];

describe("unfiltered baseline", () => {
  it("shows both homes, every bed card and the Tentative card", () => {
    const html = render();
    expect(homes(html)).toEqual(["#1 Alpha", "#2 Bravo"]);
    expect(bedCards(html)).toHaveLength(6);
    expect(roomHeaders(html)).toBe(5);
    expect(hasTentative(html)).toBe(true);
  });
});

describe("Vacancies Only", () => {
  it("is a third option in the second dropdown", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync(new URL("../../pages/Occupancy.jsx", import.meta.url), "utf8");
    expect(src).toContain("<SelectItem value={VACANCY_FILTER_VACANCIES_ONLY}>Vacancies Only</SelectItem>");
    expect(F.VACANCY_FILTER_VACANCIES_ONLY).toBe("vacancies_only");
  });

  it("shows only red cards in bookable rooms; homes without one are hidden", () => {
    const html = render({ vacancy: "vacancies_only" });
    expect(homes(html)).toEqual(["#1 Alpha"]); // Bravo's only red bed is in an office
    expect(bedCards(html)).toEqual(["Rm 1 · Bed B"]); // not the caregiver-room red bed
    expect(roomHeaders(html)).toBe(1);
    expect(html).not.toContain("Ann");
    expect(html).not.toContain("Bea");
    expect(hasTentative(html)).toBe(false);
  });

  it("the rule: vacant + bookable room only", () => {
    const f = { vacancy: "vacancies_only", tile: null };
    expect(F.bedCardMatches("vacant", ROOMS[0], f)).toBe(true);
    expect(F.bedCardMatches("vacant", ROOMS[1], f)).toBe(false); // caregiver
    expect(F.bedCardMatches("vacant", ROOMS[4], f)).toBe(false); // office
    expect(F.bedCardMatches("vacant", { ...ROOMS[0], status: "inactive" }, f)).toBe(false);
    expect(F.bedCardMatches("vacant", { ...ROOMS[0], room_type: null }, f)).toBe(false);
    for (const s of ["filled", "reserved", "on_hold", "recuperative", "ils_kaiser", "asc", "billing_review", "not_available"]) {
      expect(F.bedCardMatches(s, ROOMS[0], f)).toBe(false);
    }
    expect(F.tentativeCardMatches(f)).toBe(false);
  });
});

describe("colour tiles", () => {
  const items = [{ key: "filled", label: "FILLED" }, { key: "vacant", label: "VACANT" }, { key: "tentative", label: "T" }];
  const tilesOf = (selected) => {
    const onSelect = vi.fn();
    const tree = LegendTiles({ items, selected, onSelect });
    return { onSelect, buttons: React.Children.toArray(tree.props.children) };
  };

  it("click selects a tile; clicking it again clears; another tile switches", () => {
    let t = tilesOf(null);
    t.buttons[1].props.onClick();
    expect(t.onSelect).toHaveBeenLastCalledWith("vacant");
    t = tilesOf("vacant");
    t.buttons[1].props.onClick();
    expect(t.onSelect).toHaveBeenLastCalledWith(null);
    t.buttons[0].props.onClick();
    expect(t.onSelect).toHaveBeenLastCalledWith("filled");
  });

  it("selected tile is ringed, the others dimmed; nothing dimmed with no selection", () => {
    const html = renderToStaticMarkup(React.createElement(LegendTiles, { items, selected: "vacant", onSelect: () => {} }));
    expect(html).toMatch(/aria-pressed="true"[^>]*class="[^"]*ring-2/);
    expect((html.match(/opacity-40/g) || []).length).toBe(2);
    const none = renderToStaticMarkup(React.createElement(LegendTiles, { items, selected: null, onSelect: () => {} }));
    expect(none).not.toContain("opacity-40");
    expect(none).not.toContain("ring-2");
  });

  it("the page legend keeps its labels and colours", () => {
    const html = render();
    for (const label of ["FILLED", "VACANT", "RESERVED", "ON HOLD", "RECUPERATIVE", "ILS / KAISER", "ASC", "NEEDS BILLING REVIEW", "Tentative (not moved in, own card)"]) {
      expect(html).toContain(`>${label}</button>`);
    }
    expect(html).toContain("background-color:#ff0000");
  });

  it("VACANT tile: every red card (any room), nothing else", () => {
    const html = render({ tile: "vacant" });
    expect(homes(html)).toEqual(["#1 Alpha", "#2 Bravo"]);
    expect(bedCards(html).sort()).toEqual(["Rm 1 · Bed B", "Rm 2 · Bed A", "Rm 2 · Bed A"]);
    expect(html).not.toContain("Ann");
    expect(hasTentative(html)).toBe(false);
  });

  it("ON HOLD tile: only Bea's card, only Alpha, only her room header", () => {
    const html = render({ tile: "on_hold" });
    expect(homes(html)).toEqual(["#1 Alpha"]);
    expect(bedCards(html)).toEqual(["Rm 3 · Bed A"]);
    expect(roomHeaders(html)).toBe(1);
    expect(html).toContain("Bea");
  });

  it("each card sits under exactly one tile (its own colour)", () => {
    const keys = ["filled", "vacant", "reserved", "on_hold", "recuperative", "ils_kaiser", "asc", "billing_review", "not_available"];
    const total = keys.reduce((n, tile) => n + bedCards(render({ tile })).length, 0);
    expect(total).toBe(BEDS.length);
    expect(bedCards(render({ tile: "ils_kaiser" }))).toEqual(["Rm 1 · Bed A"]);
    expect(render({ tile: "ils_kaiser" })).toContain("Cal");
  });

  it("Tentative tile filters by card type: Tentative cards only", () => {
    const html = render({ tile: "tentative" });
    expect(homes(html)).toEqual(["#2 Bravo"]);
    expect(bedCards(html)).toHaveLength(0);
    expect(hasTentative(html)).toBe(true);
    expect(roomHeaders(html)).toBe(1);
  });

  it("a tile with no matching card keeps the existing empty message", () => {
    const html = render({ tile: "asc" });
    expect(html).toContain("No facilities match the current filters.");
    expect(homes(html)).toEqual([]);
  });
});

describe("tile + dropdowns together", () => {
  it("facility dropdown + tile", () => {
    const html = render({ facility: "fB", tile: "vacant" });
    expect(homes(html)).toEqual(["#2 Bravo"]);
    expect(bedCards(html)).toEqual(["Rm 2 · Bed A"]);
  });

  it("Homes with Vacancies Only + tile: home must have an opening AND a matching card", () => {
    const html = render({ vacancy: "has_vacancy", tile: "ils_kaiser" });
    expect(html).toContain("No facilities match the current filters."); // Bravo has no opening
    const filled = render({ vacancy: "has_vacancy", tile: "filled" });
    expect(homes(filled)).toEqual(["#1 Alpha"]);
  });

  it("Vacancies Only + VACANT tile = bookable red only; + another tile = nothing", () => {
    expect(bedCards(render({ vacancy: "vacancies_only", tile: "vacant" }))).toEqual(["Rm 1 · Bed B"]);
    expect(render({ vacancy: "vacancies_only", tile: "filled" })).toContain("No facilities match the current filters.");
    expect(render({ vacancy: "vacancies_only", tile: "tentative" })).toContain("No facilities match the current filters.");
  });

  it("Clear filters shows with only a tile on, and resets the tile too", async () => {
    expect(render()).not.toContain("Clear filters");
    expect(render({ tile: "vacant" })).toContain("Clear filters");
    const fs = await import("node:fs");
    const src = fs.readFileSync(new URL("../../pages/Occupancy.jsx", import.meta.url), "utf8");
    expect(src).toContain('setFilterFacility("all"); setFilterVacancy(VACANCY_FILTER_ALL); setFilterTile(null);');
  });
});

describe("numbers never move while filtering", () => {
  const base = render();
  it("baseline numbers (header + each home)", () => {
    expect(numbers(base)).toEqual([
      "Facilities=2", "Total Beds=6", "Occupied=3", "Vacant=1", "Occupancy=50%", "Tentative move-ins=1",
      "Occupied=2", "Vacant=1", "Total Beds=4",
      "Occupied=1", "Vacant=0", "Total Beds=2",
    ]);
    expect(pctFull(base)).toEqual(["50% Full", "50% Full"]);
  });

  for (const f of [
    { vacancy: "vacancies_only" }, { tile: "vacant" }, { tile: "on_hold" }, { tile: "filled" },
    { tile: "tentative" }, { vacancy: "has_vacancy", tile: "filled" }, { facility: "fA", tile: "vacant" },
  ]) {
    it(`same header numbers, and each shown home's numbers unchanged: ${JSON.stringify(f)}`, () => {
      const html = render(f);
      const n = numbers(html);
      expect(n.slice(0, 6)).toEqual(numbers(base).slice(0, 6));
      const perHome = { "#1 Alpha": ["Occupied=2", "Vacant=1", "Total Beds=4"], "#2 Bravo": ["Occupied=1", "Vacant=0", "Total Beds=2"] };
      expect(n.slice(6)).toEqual(homes(html).flatMap(h => perHome[h]));
    });
  }
});
