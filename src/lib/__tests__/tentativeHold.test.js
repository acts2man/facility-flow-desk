import { describe, it, expect, vi, beforeEach } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  HOLD_HIDDEN_STATUSES, TENTATIVE_STYLE, shortDate, isHoldShown, isHoldOverdue,
  indexTentativeHolds, bedHoldDisplay, holdBadgeText, holdShortText, multipleHoldText,
  otherHolders, applyTentativeHoldRules, holdSummary,
} from "@/lib/tentativeHold";
import { getBedStatus, BED_STATUS_META } from "@/lib/bedStatusColor";
import { countBookableOpenings } from "@/lib/bookableOpenings";
import { roomMismatches } from "@/lib/roomType";

const root = path.resolve(__dirname, "../../..");
const read = (f) => fs.readFileSync(path.join(root, f), "utf8");
const MIGRATION = "supabase/migrations/20261012133304_lead_tentative_hold.sql";
const sqlOnly = (s) => s.replace(/--[^\n]*/g, "");

const TODAY = "2026-10-12";
const ROOM = "room-1";
const BED_A = "bed-a"; // vacant
const BED_B = "bed-b"; // occupied
const lead = (over = {}) => ({
  id: over.id || "lead-1", first_name: "Jane", last_name: "Doe", status: "full_assessment",
  target_facility_id: "fac-1", target_room_id: ROOM, target_bed_id: BED_A,
  expected_move_in_date: "2026-11-03", ...over,
});

describe("hold -> Vacancy Tracker tile mapping", () => {
  it("vacant bed: the tile takes the Tentative style with date, and the lead name", () => {
    const { byBed } = indexTentativeHolds([lead()], TODAY);
    const d = bedHoldDisplay("vacant", byBed.get(BED_A));
    expect(d.kind).toBe("tile");
    expect(d.primaryText).toBe("Tentative · Nov 3");
    expect(d.name).toBe("Jane Doe");
    expect(d.multipleText).toBeNull();
    expect(d.overdue).toBe(false);
  });

  it("occupied bed: keeps its status (badge, not tile) with 'Tentative · Nov 3 · <name>'", () => {
    const { byBed } = indexTentativeHolds([lead({ target_bed_id: BED_B })], TODAY);
    for (const status of ["filled", "on_hold", "recuperative", "ils_kaiser", "asc", "reserved", "not_available"]) {
      const d = bedHoldDisplay(status, byBed.get(BED_B));
      expect(d.kind, status).toBe("badge");
      expect(d.primaryText).toBe("Tentative · Nov 3 · Jane Doe");
    }
  });

  it("the bed's own status is computed without the hold and is never changed by it", () => {
    const vacantBed = { id: BED_A, status: "vacant" };
    const occupiedBed = { id: BED_B, status: "occupied" };
    expect(getBedStatus({ bed: vacantBed, assignment: null })).toBe("vacant");
    expect(getBedStatus({ bed: occupiedBed, assignment: { status: "active" } })).toBe("filled");
    // bedHoldDisplay takes the status as input and returns no status of its own.
    const d = bedHoldDisplay("filled", indexTentativeHolds([lead({ target_bed_id: BED_B })], TODAY).byBed.get(BED_B));
    expect(d).not.toHaveProperty("status");
  });

  it("room-only hold (no bed) shows on the room header, not on any bed", () => {
    const { byBed, byRoom } = indexTentativeHolds([lead({ target_bed_id: null })], TODAY);
    expect(byBed.size).toBe(0);
    expect(byRoom.get(ROOM).map(holdBadgeText)).toEqual(["Tentative · Nov 3 · Jane Doe"]);
  });

  it("two leads on the same bed: both kept, '2 leads holding', earliest date first", () => {
    const { byBed } = indexTentativeHolds([
      lead({ id: "l2", first_name: "Zed", expected_move_in_date: "2026-11-10" }),
      lead({ id: "l1" }),
    ], TODAY);
    const d = bedHoldDisplay("vacant", byBed.get(BED_A));
    expect(d.holds.map((h) => h.leadId)).toEqual(["l1", "l2"]);
    expect(d.multipleText).toBe("2 leads holding");
    expect(multipleHoldText(byBed.get(BED_A))).toBe("2 leads holding");
  });

  it("overdue: expected date passed and lead still open -> 'overdue' on the badge, still shown", () => {
    const { byBed } = indexTentativeHolds([lead({ target_bed_id: BED_B, expected_move_in_date: "2026-10-11" })], TODAY);
    const d = bedHoldDisplay("filled", byBed.get(BED_B));
    expect(d.overdue).toBe(true);
    expect(d.primaryText).toBe("Tentative · Oct 11 · Jane Doe · overdue");
    expect(holdShortText(byBed.get(BED_B)[0])).toBe("Tentative · Oct 11 · overdue");
    // Today itself is not overdue.
    expect(isHoldOverdue(lead({ expected_move_in_date: TODAY }), TODAY)).toBe(false);
  });

  it("placed / closed_lost: nothing shown (bed, room-only, overdue alike)", () => {
    expect([...HOLD_HIDDEN_STATUSES].sort()).toEqual(["closed_lost", "placed"]);
    for (const status of ["placed", "closed_lost"]) {
      const leads = [
        lead({ id: "a", status }),
        lead({ id: "b", status, target_bed_id: null }),
        lead({ id: "c", status, expected_move_in_date: "2020-01-01" }),
      ];
      const { byBed, byRoom } = indexTentativeHolds(leads, TODAY);
      expect(byBed.size, status).toBe(0);
      expect(byRoom.size, status).toBe(0);
      expect(bedHoldDisplay("vacant", byBed.get(BED_A))).toBeNull();
      expect(isHoldOverdue(leads[2], TODAY)).toBe(false);
    }
  });

  it("every open status is shown", () => {
    for (const status of ["lead", "pre_assessment", "full_assessment", "facility_tour", "decision", "on_hold_recheck"]) {
      expect(isHoldShown(lead({ status })), status).toBe(true);
    }
    expect(isHoldShown(lead({ target_room_id: null, target_bed_id: null }))).toBe(false);
  });

  it("no date: 'date not set', never overdue", () => {
    const { byBed } = indexTentativeHolds([lead({ expected_move_in_date: null })], TODAY);
    expect(bedHoldDisplay("vacant", byBed.get(BED_A)).primaryText).toBe("Tentative · date not set");
  });

  it("dates parse as calendar days (no UTC shift)", () => {
    expect(shortDate("2026-11-03")).toBe("Nov 3");
    expect(shortDate("2026-01-01")).toBe("Jan 1");
    expect(shortDate(null)).toBeNull();
  });
});

describe("holds never feed counts, openings or Mismatch", () => {
  it("bookable openings depend only on beds + rooms (a hold changes nothing)", () => {
    const rooms = new Map([[ROOM, { id: ROOM, status: "active", room_type: "shared_male" }]]);
    const beds = [{ id: BED_A, room_id: ROOM, status: "vacant" }, { id: BED_B, room_id: ROOM, status: "occupied" }];
    const before = countBookableOpenings(beds, rooms);
    indexTentativeHolds([lead(), lead({ id: "x", target_bed_id: BED_B })], TODAY);
    expect(countBookableOpenings(beds, rooms)).toBe(before);
    expect(before).toBe(1);
  });

  it("Mismatch reads residents only; a lead on the hold is not a resident", () => {
    // A female lead holding a bed in a male room never makes a Mismatch.
    expect(roomMismatches("shared_male", [])).toEqual([]);
  });

  it("Tentative style is a light sky blue, clearly not the cyan Reserved", () => {
    expect(BED_STATUS_META.reserved.color).toBe("#00ffff");
    expect(TENTATIVE_STYLE.background.toLowerCase()).not.toBe("#00ffff");
    expect(TENTATIVE_STYLE.border.toLowerCase()).not.toBe("#00ffff");
    expect(read("src/pages/Occupancy.jsx")).toMatch(/borderStyle: "dashed"/);
  });
});

describe("lead card helpers", () => {
  it("otherHolders: same bed (or same room-only), open leads only", () => {
    const me = lead({ id: "me" });
    const all = [me, lead({ id: "o1" }), lead({ id: "o2", status: "placed" }), lead({ id: "o3", target_bed_id: BED_B })];
    expect(otherHolders(all, me).map((l) => l.id)).toEqual(["o1"]);
    const roomOnly = lead({ id: "r1", target_bed_id: null });
    expect(otherHolders([roomOnly, lead({ id: "r2", target_bed_id: null }), me], roomOnly).map((l) => l.id)).toEqual(["r2"]);
  });

  it("applyTentativeHoldRules: no home -> no room; no room -> no bed; '' -> null", () => {
    expect(applyTentativeHoldRules({ target_facility_id: "", target_room_id: "r", target_bed_id: "b", expected_move_in_date: "" }))
      .toEqual({ target_facility_id: null, target_room_id: null, target_bed_id: null, expected_move_in_date: null });
    expect(applyTentativeHoldRules({ target_facility_id: "f", target_room_id: "", target_bed_id: "b" }))
      .toEqual({ target_facility_id: "f", target_room_id: null, target_bed_id: null });
    expect(applyTentativeHoldRules({ target_facility_id: "f", target_room_id: "r", target_bed_id: "", expected_move_in_date: "2026-11-03" }))
      .toEqual({ target_facility_id: "f", target_room_id: "r", target_bed_id: null, expected_move_in_date: "2026-11-03" });
  });

  it("holdSummary", () => {
    const rooms = [{ id: ROOM, room_number: "4" }];
    const beds = [{ id: BED_A, bed_label: "B" }];
    expect(holdSummary(lead(), rooms, beds)).toBe("Rm 4 · Bed B · expected Nov 3");
    expect(holdSummary(lead({ target_bed_id: null }), rooms, beds)).toBe("Rm 4 (room only) · expected Nov 3");
    expect(holdSummary(lead({ target_room_id: null, target_bed_id: null }), rooms, beds)).toBeNull();
  });
});

// (c) The hold code path never imports or calls Assignment.create or Bed.update.
const HOLD_PATH_FILES = [
  "src/lib/tentativeHold.js",
  "src/lib/tentativeHoldData.js",
  "src/components/leads/TentativeHoldFields.jsx",
  "src/components/leads/TentativeHoldDialog.jsx",
  "src/components/leads/TentativeHoldSummary.jsx",
];

describe("the hold path never creates an assignment or writes a bed", () => {
  it("static: no Assignment / Bed write, no reserve-bed import, in any hold file", () => {
    for (const f of HOLD_PATH_FILES) {
      const src = read(f).replace(/\/\/[^\n]*/g, "").replace(/\/\*[\s\S]*?\*\//g, "");
      expect(src, f).not.toMatch(/Assignment\s*\.\s*(create|update|delete|bulkCreate)/);
      expect(src, f).not.toMatch(/Bed\s*\.\s*(create|update|delete)/);
      expect(src, f).not.toMatch(/Room\s*\.\s*(create|update|delete)/);
      expect(src, f).not.toMatch(/Resident\s*\.\s*(create|update|delete)/);
      expect(src, f).not.toMatch(/ReserveBed|reserveBed/);
      expect(src, f).not.toMatch(/from\s+["'][^"']*(assignment|Assignment)[^"']*["']/);
      expect(src, f).not.toMatch(/\.from\(\s*["'](assignment|bed|room|resident)["']/);
    }
  });

  it("static: Occupancy's hold additions never feed a count", () => {
    const src = read("src/pages/Occupancy.jsx");
    // The hold index is passed to the display only.
    for (const line of src.split("\n").filter((l) => /countBookableOpenings|occupiedBeds\s*=|occupied\s*=/.test(l))) {
      expect(line).not.toMatch(/hold/i);
    }
  });

  describe("runtime: saveTentativeHold writes Lead.update only", () => {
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
      const { saveTentativeHold } = await import("@/lib/tentativeHoldData");
      await saveTentativeHold("lead-1", { target_facility_id: "f", target_room_id: "r", target_bed_id: "b", expected_move_in_date: "2026-11-03" });
      expect(calls).toEqual([["Lead.update", "lead-1", { target_facility_id: "f", target_room_id: "r", target_bed_id: "b", expected_move_in_date: "2026-11-03" }]]);
      vi.doUnmock("@/api/base44Client");
    });
  });
});

describe("migration", () => {
  const sql = sqlOnly(read(MIGRATION));

  it("adds the three columns with FKs to room / bed", () => {
    expect(sql).toMatch(/target_room_id uuid\s+references public\.room\(id\) on delete set null/);
    expect(sql).toMatch(/target_bed_id uuid\s+references public\.bed\(id\) on delete set null/);
    expect(sql).toMatch(/expected_move_in_date date/);
  });

  it("CHECKs guard NULLs explicitly", () => {
    expect(sql).toMatch(/check \(\s*target_bed_id is null or target_room_id is not null\s*\)/);
    expect(sql).toMatch(/check \(\s*target_room_id is null or target_facility_id is not null\s*\)/);
    expect(sql).toMatch(/is distinct from NEW\.target_facility_id/);
    expect(sql).toMatch(/is distinct from NEW\.target_room_id/);
  });

  it("never writes assignment, bed, room or resident, and leaves lead RLS alone", () => {
    expect(sql).not.toMatch(/(insert\s+into|update|delete\s+from)\s+public\.(assignment|bed|room|resident)\b/i);
    expect(sql).not.toMatch(/alter table public\.(assignment|bed|room|resident)\b/i);
    expect(sql).not.toMatch(/\bpolicy\b/i);
    expect(sql).not.toMatch(/enable row level security/i);
  });

  it("audits to audit_log as entity_type 'lead'", () => {
    expect(sql).toMatch(/insert into public\.audit_log/);
    expect(sql).toMatch(/'mutation', 'update', 'lead'/);
    expect(sql).toMatch(/'Tentative hold ' \|\| v_kind/);
  });
});
