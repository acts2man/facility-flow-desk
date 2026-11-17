import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router-dom";
import {
  HOLD_HIDDEN_STATUSES, TENTATIVE_STYLE, TENTATIVE_STATUSES, TENTATIVE_STATUS_OTHER, HOLD_FIELDS,
  shortDate, isHoldShown, isHoldOverdue, indexTentativeHolds, countTentativeCards, cardPlaceText, cardPlaceTitle,
  tentativeStatusLabel, tentativeHoldError, otherHolders, applyTentativeHoldRules, holdPlaceText, holdDateText,
} from "@/lib/tentativeHold";
import { getBedStatus, getBedStatusColor, BED_STATUS_META } from "@/lib/bedStatusColor";
import { countBookableOpenings } from "@/lib/bookableOpenings";
import { roomMismatches } from "@/lib/roomType";
import TentativeCard from "@/components/vacancy/TentativeCard";

const root = path.resolve(__dirname, "../../..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const HOLD_MIGRATION = "supabase/migrations/20261012133304_lead_tentative_hold.sql";
const STATUS_MIGRATION = "supabase/migrations/20261013202556_lead_tentative_status.sql";
const sqlOnly = (s) => s.replace(/--[^\n]*/g, "");

const TODAY = "2026-10-12";
const ROOM = "room-1";
const BED_A = "bed-a"; // vacant
const BED_B = "bed-b"; // occupied
const lead = (over = {}) => ({
  id: over.id || "lead-1", first_name: "Jane", last_name: "Doe", status: "full_assessment",
  target_facility_id: "fac-1", target_room_id: ROOM, target_bed_id: BED_A,
  expected_move_in_date: "2026-11-03", tentative_status: null, tentative_status_other: null, ...over,
});
const render = (el) => renderToStaticMarkup(React.createElement(MemoryRouter, null, el));

// ─── (a) drift: JS list vs the migration CHECK and label function ───────────
describe("tentative status: JS list matches the migration", () => {
  const sql = sqlOnly(read(STATUS_MIGRATION));

  it("CHECK allows exactly the JS values (parsed from lead_tentative_status_check)", () => {
    const m = sql.match(/add constraint lead_tentative_status_check check \(([\s\S]*?)\n\);/);
    expect(m, "lead_tentative_status_check not found").toBeTruthy();
    expect(m[1]).toMatch(/tentative_status is null\s+or tentative_status in \(/); // explicit NULL guard
    const inList = m[1].match(/in \(([\s\S]*?)\)/)[1];
    const sqlValues = [...inList.matchAll(/'([^']+)'/g)].map((x) => x[1]);
    expect(sqlValues).toEqual(TENTATIVE_STATUSES.map((s) => s.value));
  });

  it("label function returns exactly the JS labels, value for value", () => {
    const m = sql.match(/create or replace function public\.lead_tentative_status_label[\s\S]*?\$fn\$([\s\S]*?)\$fn\$/);
    expect(m, "lead_tentative_status_label not found").toBeTruthy();
    const pairs = [...m[1].matchAll(/when '([^']+)'\s+then '((?:[^']|'')*)'/g)].map((x) => [x[1], x[2].replace(/''/g, "'")]);
    expect(pairs).toEqual(TENTATIVE_STATUSES.map((s) => [s.value, s.label]));
  });

  it("exactly the 8 agreed values and labels", () => {
    expect(TENTATIVE_STATUSES).toEqual([
      { value: "pending_mastercare_approval", label: "Pending MasterCare Approval" },
      { value: "pending_discharge", label: "Pending hospital/SNF discharge" },
      { value: "waiting_move_out", label: "Waiting on current resident to move out" },
      { value: "waiting_paperwork", label: "Waiting on paperwork/signing" },
      { value: "move_in_confirmed", label: "Move-in confirmed" },
      { value: "pending_loa", label: "Pending LOA from payer" },
      { value: "pending_transition_plan", label: "Pending approved transition plan" },
      { value: "other", label: "Other" },
    ]);
    expect(TENTATIVE_STATUS_OTHER).toBe("other");
  });

  it("other-text and requires-room CHECKs guard NULL explicitly; no DROP of existing objects", () => {
    expect(sql).toMatch(/when tentative_status is not null and tentative_status = 'other'\s+then coalesce\(btrim\(tentative_status_other\), ''\) <> ''\s+else tentative_status_other is null/);
    expect(sql).toMatch(/check \(\s*tentative_status is null or target_room_id is not null\s*\)/);
    expect(sql).not.toMatch(/'\{\}'::jsonb/);
    expect(sql).toMatch(/v_changes\s+jsonb := jsonb_build_object\(\);/);
    expect(sql).not.toMatch(/drop (table|column|function|trigger|policy|view)/i);
    // Only constraints this file itself adds are (re)created with drop-if-exists.
    for (const d of sql.matchAll(/drop constraint if exists (\w+)/g)) {
      expect(d[1]).toMatch(/^lead_tentative_status_/);
    }
    expect(sql).toMatch(/create or replace trigger lead_tentative_hold_audit/);
    expect(sql).toMatch(/tentative_status, tentative_status_other\s+on public\.lead/);
    expect(sql).toMatch(/exception when others then\s+raise warning/); // fail-safe audit
  });

  it("status change goes into the same single audit row as the other hold fields", () => {
    expect(sql).toMatch(/OLD\.tentative_status is not distinct from NEW\.tentative_status/);
    expect(sql).toMatch(/jsonb_build_object\('tentative_status', jsonb_build_object\('old'/);
    expect((sql.match(/insert into public\.audit_log/g) || []).length).toBe(1);
  });

  it("never writes assignment, bed, room or resident; no policy change", () => {
    for (const f of [HOLD_MIGRATION, STATUS_MIGRATION]) {
      const s = sqlOnly(read(f));
      expect(s, f).not.toMatch(/(insert\s+into|update|delete\s+from)\s+public\.(assignment|bed|room|resident)\b/i);
      expect(s, f).not.toMatch(/alter table public\.(assignment|bed|room|resident)\b/i);
      expect(s, f).not.toMatch(/\bpolicy\b/i);
    }
  });
});

describe("status labels and rules", () => {
  it("label per value; Other shows the typed text", () => {
    expect(tentativeStatusLabel(lead({ tentative_status: "pending_loa" }))).toBe("Pending LOA from payer");
    expect(tentativeStatusLabel(lead({ tentative_status: "other", tentative_status_other: " Waiting on POA " }))).toBe("Other: Waiting on POA");
    expect(tentativeStatusLabel(lead())).toBeNull();
  });

  it("applyTentativeHoldRules: no room -> no bed and no status; not 'other' -> no text", () => {
    expect(applyTentativeHoldRules({ target_facility_id: "f", target_room_id: "", target_bed_id: "b", tentative_status: "pending_loa", tentative_status_other: "x" }))
      .toEqual({ target_facility_id: "f", target_room_id: null, target_bed_id: null, tentative_status: null, tentative_status_other: null });
    expect(applyTentativeHoldRules({ target_facility_id: "f", target_room_id: "r", tentative_status: "pending_loa", tentative_status_other: "x" }))
      .toMatchObject({ tentative_status: "pending_loa", tentative_status_other: null });
    expect(applyTentativeHoldRules({ target_facility_id: "f", target_room_id: "r", tentative_status: "other", tentative_status_other: "  POA  " }))
      .toMatchObject({ tentative_status: "other", tentative_status_other: "POA" });
    expect(applyTentativeHoldRules({ target_facility_id: "", target_room_id: "r", target_bed_id: "b", expected_move_in_date: "" }))
      .toEqual({ target_facility_id: null, target_room_id: null, target_bed_id: null, expected_move_in_date: null });
  });

  it("tentativeHoldError: Other needs text", () => {
    expect(tentativeHoldError({ target_room_id: "r", tentative_status: "other", tentative_status_other: " " })).toMatch(/Other/);
    expect(tentativeHoldError({ target_room_id: "r", tentative_status: "other", tentative_status_other: "POA" })).toBeNull();
    expect(tentativeHoldError({ target_room_id: "r", tentative_status: "pending_loa" })).toBeNull();
  });
});

// ─── (b) own card, no change to beds / counts / openings / Mismatch ────────
describe("Vacancy Tracker: each hold is its own card in the room", () => {
  it("bed hold and room-only hold both become cards in that room", () => {
    const { byRoom } = indexTentativeHolds([lead(), lead({ id: "l2", first_name: "Room", target_bed_id: null })], TODAY);
    // Same date -> sorted by name: Jane Doe, then Room Doe.
    expect(byRoom.get(ROOM).map((h) => [h.leadId, h.bedId])).toEqual([["lead-1", BED_A], ["l2", null]]);
  });

  it("card data: initials, name, status label, 'Move-in: Nov 3'", () => {
    const [h] = indexTentativeHolds([lead({ tentative_status: "waiting_move_out" })], TODAY).byRoom.get(ROOM);
    expect(h).toMatchObject({ initials: "JD", name: "Jane Doe", statusLabel: "Waiting on current resident to move out", moveInText: "Move-in: Nov 3", overdue: false });
  });

  it("a card shows with NO date: 'Move-in date: not set'", () => {
    const [h] = indexTentativeHolds([lead({ expected_move_in_date: null })], TODAY).byRoom.get(ROOM);
    expect(h.moveInText).toBe("Move-in date: not set");
    expect(h.overdue).toBe(false);
  });

  it("rendered card: TENTATIVE pill, dashed sky border, initials, name, status pill, move-in line", () => {
    const [h] = indexTentativeHolds([lead({ tentative_status: "pending_mastercare_approval" })], TODAY).byRoom.get(ROOM);
    const html = render(React.createElement(TentativeCard, { hold: h, placeText: "Rm 1", placeTitle: "Prefers Bed A" }));
    expect(html).toContain("TENTATIVE");
    expect(html).toContain("border-dashed");
    expect(html).toContain("background:#e0f2fe");
    expect(html).toContain("border-color:#0284c7");
    expect(html).toContain(">JD<");
    expect(html).toContain("Jane Doe");
    expect(html).toContain("Pending MasterCare Approval");
    expect(html).toContain("Move-in: Nov 3");
    expect(html).toContain(">Rm 1<");
    expect(html).not.toContain("Rm 1 · Bed");
    expect(html).toContain('href="/leads/lead-1"');
  });

  it("rendered card without a date still renders", () => {
    const [h] = indexTentativeHolds([lead({ expected_move_in_date: null })], TODAY).byRoom.get(ROOM);
    expect(render(React.createElement(TentativeCard, { hold: h, placeText: "Rm 1" }))).toContain("Move-in date: not set");
  });

  it("two leads on the same bed: two cards, each says '2 leads holding this bed'", () => {
    const cards = indexTentativeHolds([lead({ id: "a" }), lead({ id: "b", first_name: "Zed", expected_move_in_date: "2026-11-10" })], TODAY).byRoom.get(ROOM);
    expect(cards.map((h) => h.leadId)).toEqual(["a", "b"]);
    expect(cards.every((h) => h.sameBedCount === 2)).toBe(true);
    const html = render(React.createElement(TentativeCard, { hold: cards[0], placeText: "x" }));
    expect(html).toContain("2 leads holding this bed");
  });

  it("overdue: date passed and lead open -> ' · overdue', still shown", () => {
    const [h] = indexTentativeHolds([lead({ expected_move_in_date: "2026-10-11" })], TODAY).byRoom.get(ROOM);
    expect(h.overdue).toBe(true);
    expect(render(React.createElement(TentativeCard, { hold: h, placeText: "x" }))).toContain("Move-in: Oct 11 · overdue");
    expect(isHoldOverdue(lead({ expected_move_in_date: TODAY }), TODAY)).toBe(false);
  });

  it("placed / closed_lost: no card at all", () => {
    expect([...HOLD_HIDDEN_STATUSES].sort()).toEqual(["closed_lost", "placed"]);
    for (const status of ["placed", "closed_lost"]) {
      const { byRoom } = indexTentativeHolds([lead({ status }), lead({ id: "b", status, target_bed_id: null })], TODAY);
      expect(byRoom.size, status).toBe(0);
    }
    for (const status of ["lead", "pre_assessment", "full_assessment", "facility_tour", "decision", "on_hold_recheck"]) {
      expect(isHoldShown(lead({ status })), status).toBe(true);
    }
  });

  it("place pill text is the room only; the bed is a tooltip", () => {
    const [h] = indexTentativeHolds([lead()], TODAY).byRoom.get(ROOM);
    expect(cardPlaceText(h, "4")).toBe("Rm 4");
    expect(cardPlaceTitle(h, [{ id: BED_A, bed_label: "B" }])).toBe("Prefers Bed B");
    const [r] = indexTentativeHolds([lead({ target_bed_id: null })], TODAY).byRoom.get(ROOM);
    expect(cardPlaceText(r, "4")).toBe("Rm 4");
    expect(cardPlaceTitle(r, [])).toBeNull();
  });

  it("bed colors are computed without the hold: vacant stays red, occupied stays its color", () => {
    expect(getBedStatusColor({ bed: { status: "vacant" }, assignment: null }).color).toBe("#ff0000");
    expect(getBedStatus({ bed: { status: "occupied" }, assignment: { status: "active" } })).toBe("filled");
    expect(BED_STATUS_META.reserved.color).toBe("#00ffff");
    expect(TENTATIVE_STYLE.background.toLowerCase()).not.toBe("#00ffff");
  });

  it("bookable openings and Mismatch ignore holds", () => {
    const rooms = new Map([[ROOM, { id: ROOM, status: "active", room_type: "shared_male" }]]);
    const beds = [{ id: BED_A, room_id: ROOM, status: "vacant" }, { id: BED_B, room_id: ROOM, status: "occupied" }];
    const before = countBookableOpenings(beds, rooms);
    indexTentativeHolds([lead(), lead({ id: "x", target_bed_id: BED_B })], TODAY);
    expect(countBookableOpenings(beds, rooms)).toBe(before);
    expect(before).toBe(1);
    expect(roomMismatches("shared_male", [])).toEqual([]); // leads are never residents
  });

  it("Occupancy.jsx: bed tile and room header carry no hold code; counts never read holds", () => {
    const src = read("src/pages/Occupancy.jsx");
    const fnBody = (name) => {
      const start = src.indexOf(`function ${name}(`);
      const next = src.indexOf("\nfunction ", start + 1);
      return src.slice(start, next === -1 ? undefined : next);
    };
    for (const name of ["BedCard", "RoomHeader"]) {
      expect(fnBody(name), name).not.toMatch(/hold\b|holds|Tentative|TENTATIVE/);
    }
    for (const line of src.split("\n").filter((l) => /countBookableOpenings\(|occupiedBeds\s*=|const occupied\s*=|const vacant\s*=|vacantBeds\s*=/.test(l))) {
      expect(line).not.toMatch(/hold|tentative/i);
    }
    expect(src).toMatch(/Tentative \(not moved in, own card\)/);
    expect(src).toMatch(/Tentative move-ins/);
    expect(src).toMatch(/with a date/);
  });
});

// ─── (c) header counter ────────────────────────────────────────────────────
describe("header counter: Tentative move-ins N", () => {
  it("N = cards on the board (rooms rendered), plus how many have a date", () => {
    const index = indexTentativeHolds([
      lead({ id: "a" }),
      lead({ id: "b", target_bed_id: null, expected_move_in_date: null }),
      lead({ id: "c", target_room_id: "room-2", target_bed_id: null }),
      lead({ id: "d", target_room_id: "room-off-board", target_bed_id: null }), // not rendered
      lead({ id: "e", status: "placed" }), // hidden
    ], TODAY);
    expect(countTentativeCards(index, [ROOM, "room-2"])).toEqual({ total: 3, withDate: 2 });
    expect(countTentativeCards(index, [])).toEqual({ total: 0, withDate: 0 });
  });
});

describe("lead card helpers", () => {
  it("otherHolders: same bed (or same room-only), open leads only", () => {
    const me = lead({ id: "me" });
    const all = [me, lead({ id: "o1" }), lead({ id: "o2", status: "placed" }), lead({ id: "o3", target_bed_id: BED_B })];
    expect(otherHolders(all, me).map((l) => l.id)).toEqual(["o1"]);
  });

  it("holdPlaceText / holdDateText", () => {
    const opts = { facilities: [{ id: "fac-1", name: "Oak" }], rooms: [{ id: ROOM, room_number: "4" }], beds: [{ id: BED_A, bed_label: "B" }] };
    expect(holdPlaceText(lead(), opts)).toBe("Tentative: Oak · Rm 4 · Bed B");
    expect(holdPlaceText(lead({ target_bed_id: null }), opts)).toBe("Tentative: Oak · Rm 4 · whole room");
    expect(holdPlaceText(lead({ target_room_id: null, target_bed_id: null }), opts)).toBeNull();
    expect(holdDateText(lead())).toBe("Nov 3");
    expect(holdDateText(lead({ expected_move_in_date: null }))).toBe("date not set");
    expect(shortDate("2026-01-01")).toBe("Jan 1");
  });

  it("lead page box: title, line and button text", () => {
    const src = read("src/components/leads/TentativeHoldSummary.jsx");
    expect(src).toContain("Hold a room for this lead");
    expect(src).toContain("Shows on the Vacancy Tracker as a Tentative card. It does not reserve the bed.");
    expect(src).toContain("Set tentative hold");
    expect(src).toMatch(/>Change</);
    expect(src).toMatch(/"Clear"/);
    for (const f of ["src/pages/LeadDetail.jsx", "src/pages/MobileLeadDetail.jsx"]) {
      expect(read(f), f).toMatch(/<TentativeHoldSummary[^>]*facilities=/);
      expect(read(f), f).toMatch(/<TentativeHoldDialog /);
    }
    const fields = read("src/components/leads/TentativeHoldFields.jsx");
    expect(fields).toContain("TENTATIVE_STATUSES.map");
    expect(fields).toMatch(/tentative_status === TENTATIVE_STATUS_OTHER/);
  });
});

// The hold code path never imports or calls Assignment / Bed writes.
const HOLD_PATH_FILES = [
  "src/lib/tentativeHold.js",
  "src/lib/tentativeHoldData.js",
  "src/components/leads/TentativeHoldFields.jsx",
  "src/components/leads/TentativeHoldDialog.jsx",
  "src/components/leads/TentativeHoldSummary.jsx",
  "src/components/vacancy/TentativeCard.jsx",
];

describe("the hold path never creates an assignment or writes a bed", () => {
  it("static: no Assignment / Bed / Room / Resident write in any hold file", () => {
    for (const f of HOLD_PATH_FILES) {
      const src = read(f).replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
      expect(src, f).not.toMatch(/Assignment\s*\.\s*(create|update|delete|bulkCreate)/);
      expect(src, f).not.toMatch(/Bed\s*\.\s*(create|update|delete)/);
      expect(src, f).not.toMatch(/Room\s*\.\s*(create|update|delete)/);
      expect(src, f).not.toMatch(/Resident\s*\.\s*(create|update|delete)/);
      expect(src, f).not.toMatch(/ReserveBed|reserveBed/);
      expect(src, f).not.toMatch(/\.from\(\s*["'](assignment|bed|room|resident)["']/);
    }
  });

  describe("runtime: saveTentativeHold / clearTentativeHold write Lead.update only", () => {
    const calls = [];
    const record = (name) => vi.fn(async (...args) => { calls.push([name, ...args]); return {}; });
    beforeEach(() => { calls.length = 0; });

    it("one Lead.update with only the hold fields; nothing else touched", async () => {
      vi.resetModules();
      const entities = {};
      for (const e of ["Lead", "Assignment", "Bed", "Room", "Resident"]) {
        entities[e] = { create: record(`${e}.create`), update: record(`${e}.update`), delete: record(`${e}.delete`), list: record(`${e}.list`), filter: record(`${e}.filter`) };
      }
      vi.doMock("@/api/base44Client", () => ({ base44: { entities } }));
      const { saveTentativeHold, clearTentativeHold } = await import("@/lib/tentativeHoldData");
      await saveTentativeHold("lead-1", {
        first_name: "ignored", status: "placed",
        target_facility_id: "f", target_room_id: "r", target_bed_id: "b", expected_move_in_date: "2026-11-03",
        tentative_status: "other", tentative_status_other: "POA",
      });
      await clearTentativeHold({ id: "lead-1", target_facility_id: "f" });
      expect(calls).toEqual([
        ["Lead.update", "lead-1", { target_facility_id: "f", target_room_id: "r", target_bed_id: "b", expected_move_in_date: "2026-11-03", tentative_status: "other", tentative_status_other: "POA" }],
        ["Lead.update", "lead-1", { target_facility_id: "f", target_room_id: null, target_bed_id: null, expected_move_in_date: null, tentative_status: null, tentative_status_other: null }],
      ]);
      expect(Object.keys(calls[0][2]).sort()).toEqual([...HOLD_FIELDS].sort());
      vi.doUnmock("@/api/base44Client");
    });
  });
});
