// Tentative card polish:
//   (a) the Tentative card's top-left label names the room only, never a bed;
//   (b) a home's "#NN" prefix appears exactly once on the lead page's Target
//       Home line, the hold box line and the hold dialog's Target Home field;
//   (c) with no status set, the hold box shows a "Set status" button wired to
//       the same onEdit (Change dialog) handler.
import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

// Every Button rendered records its onClick by visible text, so a test can
// "click" it from a server render (no DOM library in this repo).
const buttons = new Map();
vi.mock("@/components/ui/button", () => ({
  Button: ({ children, onClick, ...rest }) => {
    const text = React.Children.toArray(children).join("");
    buttons.set(text, onClick);
    return React.createElement("button", { type: "button", "data-variant": rest.variant || "" }, children);
  },
}));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock("@/lib/tentativeHoldData", () => ({
  HOLD_LEADS_QUERY_KEY: ["leads", "tentative-holds"],
  fetchHoldLeads: async () => [],
  clearTentativeHold: async () => ({}),
}));

const { facilityLabel } = await import("@/lib/leadCardFields");
const { indexTentativeHolds, cardPlaceText, cardPlaceTitle } = await import("@/lib/tentativeHold");
const { default: TentativeCard } = await import("@/components/vacancy/TentativeCard");
const { default: TentativeHoldSummary } = await import("@/components/leads/TentativeHoldSummary");

const root = path.resolve(__dirname, "../../..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");

// Shaped like live public.facility: name already carries "#NN ", home_number is bare.
const VITA = { id: "fac-23", name: "#23 Vita Bella Elderly Care III", home_number: "23", display_name: "Vita Bella Elderly Care III", status: "active" };
const ROOM = { id: "room-1", facility_id: "fac-23", room_number: "1" };
const BED_A = { id: "bed-a", room_id: "room-1", bed_label: "A" };
const lead = (over = {}) => ({
  id: "lead-1", first_name: "Denean", last_name: "Siebert", status: "full_assessment",
  target_facility_id: "fac-23", target_room_id: "room-1", target_bed_id: "bed-a",
  expected_move_in_date: null, tentative_status: null, tentative_status_other: null, ...over,
});
const count = (s, needle) => s.split(needle).length - 1;
const renderWithProviders = (el) => renderToStaticMarkup(
  React.createElement(QueryClientProvider, { client: new QueryClient() },
    React.createElement(MemoryRouter, null, el)),
);

beforeEach(() => buttons.clear());

describe("(a) Tentative card label names the room only", () => {
  it("bed hold: label reads 'Rm 1', the bed is only the tooltip 'Prefers Bed A'", () => {
    const [hold] = indexTentativeHolds([lead()], "2026-10-17").byRoom.get("room-1");
    const placeText = cardPlaceText(hold, ROOM.room_number);
    const placeTitle = cardPlaceTitle(hold, [BED_A]);
    expect(placeText).toBe("Rm 1");
    expect(placeTitle).toBe("Prefers Bed A");
    const html = renderToStaticMarkup(React.createElement(MemoryRouter, null,
      React.createElement(TentativeCard, { hold, placeText, placeTitle })));
    expect(html).toMatch(/title="Prefers Bed A"[^>]*>Rm 1</);
    expect(html).not.toMatch(/>[^<]*Bed A[^<]*</); // no visible text names the bed
    expect(html).not.toContain("Rm 1 · Bed");
  });

  it("room-only hold: label 'Rm 1', no tooltip", () => {
    const [hold] = indexTentativeHolds([lead({ target_bed_id: null })], "2026-10-17").byRoom.get("room-1");
    expect(cardPlaceText(hold, "1")).toBe("Rm 1");
    expect(cardPlaceTitle(hold, [BED_A])).toBeNull();
  });

  it("Occupancy passes the room-only label and the bed tooltip", () => {
    const src = read("src/pages/Occupancy.jsx");
    expect(src).toMatch(/placeText=\{cardPlaceText\(hold, room\.room_number\)\}/);
    expect(src).toMatch(/placeTitle=\{cardPlaceTitle\(hold, facilityBeds\)\}/);
  });
});

describe("(b) '#NN' prefix appears exactly once", () => {
  it("facilityLabel: live-shaped name already prefixed -> one '#23'", () => {
    expect(facilityLabel(VITA)).toBe("#23 Vita Bella Elderly Care III");
    expect(count(facilityLabel(VITA), "#23")).toBe(1);
    expect(facilityLabel({ name: "Oak", home_number: "23" })).toBe("#23 Oak");
    expect(facilityLabel({ name: "#23 Oak", home_number: "#23" })).toBe("#23 Oak");
    expect(facilityLabel({ name: "Oak" })).toBe("Oak");
    expect(facilityLabel({ name: "#23 Oak" })).toBe("#23 Oak"); // no number: name kept as-is
    expect(facilityLabel(undefined)).toBe("");
  });

  it("lead page Target Home line (desktop + mobile) uses facilityLabel once, nothing added around it", () => {
    for (const f of ["src/pages/LeadDetail.jsx", "src/pages/MobileLeadDetail.jsx"]) {
      const line = read(f).split("\n").find((l) => /label="Target [Hh]ome"/.test(l));
      expect(line, f).toMatch(/value=\{facilityLabel\(facilities\.find\(f => f\.id === lead\.target_facility_id\)\)/);
      expect(line, f).not.toMatch(/#\$\{|"#"|'#'/);
    }
  });

  it("hold box line renders '#23' exactly once", () => {
    const html = renderWithProviders(React.createElement(TentativeHoldSummary, {
      lead: lead({ tentative_status: "waiting_move_out" }), facilities: [VITA], rooms: [ROOM], beds: [BED_A], onEdit: () => {},
    }));
    expect(html).toContain("Tentative: #23 Vita Bella Elderly Care III · Rm 1 · Bed A");
    expect(count(html, "#23")).toBe(1);
  });

  it("hold dialog Target Home options use facilityLabel once, nothing added around it", () => {
    const src = read("src/components/leads/TentativeHoldDialog.jsx");
    const opt = src.split("\n").find((l) => /<SelectItem key=\{f\.id\} value=\{f\.id\}>/.test(l));
    expect(opt).toMatch(/>\{facilityLabel\(f\)\}\{f\.status !== "active" \? " \(inactive\)" : ""\}<\/SelectItem>/);
    expect(count(facilityLabel(VITA) + (VITA.status !== "active" ? " (inactive)" : ""), "#23")).toBe(1);
    // The lead form's Target Home options go through the same helper.
    expect(read("src/components/leads/LeadFormDialog.jsx")).toMatch(/\{facilityLabel\(fac\)\}\{fac\.status !== "active" \? " \(inactive\)" : ""\}/);
  });

  it("PDF/statement helper still strips the prefix (untouched)", async () => {
    const { formatFacilityDisplayName } = await import("@/lib/facilityNames");
    expect(formatFacilityDisplayName(VITA.name)).toBe("Vita Bella Elderly Care III");
  });
});

describe("(c) no status: a visible 'Set status' button opens the same Change dialog", () => {
  it("no status -> 'Status: not set' + 'Set status' button wired to onEdit (same as Change)", () => {
    const onEdit = vi.fn();
    const html = renderWithProviders(React.createElement(TentativeHoldSummary, {
      lead: lead(), facilities: [VITA], rooms: [ROOM], beds: [BED_A], onEdit,
    }));
    expect(html).toContain("Status: not set");
    expect(html).toContain(">Set status</button>");
    expect(buttons.get("Set status")).toBe(onEdit);
    expect(buttons.get("Change")).toBe(onEdit);
    buttons.get("Set status")();
    expect(onEdit).toHaveBeenCalledTimes(1);
  });

  it("status set -> label shown, no 'Set status' button", () => {
    const html = renderWithProviders(React.createElement(TentativeHoldSummary, {
      lead: lead({ tentative_status: "pending_loa" }), facilities: [VITA], rooms: [ROOM], beds: [BED_A], onEdit: () => {},
    }));
    expect(html).toContain("Status: Pending LOA from payer");
    expect(html).not.toContain("Set status");
    expect(buttons.has("Set status")).toBe(false);
  });

  it("desktop and mobile pass onEdit = open the TentativeHoldDialog (no new save path)", () => {
    for (const f of ["src/pages/LeadDetail.jsx", "src/pages/MobileLeadDetail.jsx"]) {
      const src = read(f);
      expect(src, f).toMatch(/<TentativeHoldSummary[^>]*onEdit=\{\(\) => setHoldOpen\(true\)\}/);
      expect(src, f).toMatch(/<TentativeHoldDialog open=\{holdOpen\} onOpenChange=\{setHoldOpen\} lead=\{lead\} \/>/);
    }
    const summary = read("src/components/leads/TentativeHoldSummary.jsx")
      .replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
    expect(summary).not.toMatch(/saveTentativeHold|Lead\.update/); // no save path in the box
  });
});
