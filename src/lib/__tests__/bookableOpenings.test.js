import { describe, it, expect } from "vitest";
import { isBookableOpening, isBookableRoom, countBookableOpenings } from "../bookableOpenings";

const room = (over = {}) => ({ id: "r", status: "active", room_type: "shared_female", ...over });
const bed = (over = {}) => ({ id: "b", room_id: "r", status: "vacant", ...over });

describe("isBookableRoom", () => {
  it("accepts active resident-type rooms", () => {
    expect(isBookableRoom(room({ room_type: "private" }))).toBe(true);
    expect(isBookableRoom(room({ room_type: "shared_male" }))).toBe(true);
    expect(isBookableRoom(room({ room_type: "shared_female" }))).toBe(true);
  });
  it("rejects caregiver and office rooms", () => {
    expect(isBookableRoom(room({ room_type: "caregiver" }))).toBe(false);
    expect(isBookableRoom(room({ room_type: "office" }))).toBe(false);
  });
  it("rejects NULL/blank room_type", () => {
    expect(isBookableRoom(room({ room_type: null }))).toBe(false);
    expect(isBookableRoom(room({ room_type: "" }))).toBe(false);
    expect(isBookableRoom(room({ room_type: undefined }))).toBe(false);
  });
  it("rejects non-active rooms", () => {
    expect(isBookableRoom(room({ status: "inactive" }))).toBe(false);
    expect(isBookableRoom(room({ status: null }))).toBe(false);
  });
});

describe("isBookableOpening", () => {
  it("requires the bed to be vacant", () => {
    expect(isBookableOpening(bed({ status: "vacant" }), room())).toBe(true);
    expect(isBookableOpening(bed({ status: "occupied" }), room())).toBe(false);
    expect(isBookableOpening(bed({ status: "reserved" }), room())).toBe(false);
    expect(isBookableOpening(bed({ status: "maintenance" }), room())).toBe(false);
  });
  it("requires all three conditions together", () => {
    expect(isBookableOpening(bed(), room({ room_type: "caregiver" }))).toBe(false);
    expect(isBookableOpening(bed(), room({ status: "inactive" }))).toBe(false);
    expect(isBookableOpening(bed({ status: "vacant" }), undefined)).toBe(false);
  });
});

describe("countBookableOpenings — expected tracker total = 13", () => {
  it("counts shared_female 6 + shared_male 5 + private 2, excludes caregiver/office/inactive", () => {
    const rooms = [
      { id: "sf", status: "active", room_type: "shared_female" },
      { id: "sm", status: "active", room_type: "shared_male" },
      { id: "pv", status: "active", room_type: "private" },
      { id: "cg", status: "active", room_type: "caregiver" },
      { id: "of", status: "active", room_type: "office" },
      { id: "na", status: "inactive", room_type: "shared_male" }, // inactive room
      { id: "nt", status: "active", room_type: null },            // null room_type
    ];
    const roomById = new Map(rooms.map(r => [r.id, r]));
    const mk = (roomId, n, status = "vacant") =>
      Array.from({ length: n }, (_, i) => ({ id: `${roomId}-${i}`, room_id: roomId, status }));

    const beds = [
      ...mk("sf", 6),                 // 6 bookable
      ...mk("sm", 5),                 // 5 bookable
      ...mk("pv", 2),                 // 2 bookable
      ...mk("cg", 4),                 // caregiver — excluded
      ...mk("of", 2),                 // office — excluded
      ...mk("na", 3),                 // inactive room — excluded
      ...mk("nt", 2),                 // null room_type — excluded
      ...mk("sf", 3, "occupied"),     // occupied beds — excluded
    ];

    expect(countBookableOpenings(beds, roomById)).toBe(13);
  });
});
