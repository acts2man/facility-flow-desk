import { describe, it, expect } from "vitest";
import { filterRosterRows, sortRosterRows, formatRosterDate } from "../rosterSort";

const mk = (id, last, fac, room, since, move_in, dob) => ({
  assignment: { id, start_date: since },
  resident: { id, first_name: "A", last_name: last, move_in_date: move_in, date_of_birth: dob },
  bed: { bed_label: "1" }, room: { room_number: room }, facility: { id: fac, name: fac },
});
const rows = [
  mk("1", "Baker", "H2", "2", "2026-03-01", "2025-01-01", "1940-05-05"),
  mk("2", "Adams", "H1", "1", "2026-01-15", null, "1935-12-31"),
  mk("3", "Cole", "H1", "10", null, "2024-06-30", null),
];
const ids = (r) => r.map((x) => x.assignment.id);

describe("rosterSort", () => {
  it("sorts dates both ways with empty dates last", () => {
    expect(ids(sortRosterRows(rows, { key: "since", dir: "asc" }))).toEqual(["2", "1", "3"]);
    expect(ids(sortRosterRows(rows, { key: "since", dir: "desc" }))).toEqual(["1", "2", "3"]);
    expect(ids(sortRosterRows(rows, { key: "dob", dir: "asc" }))).toEqual(["2", "1", "3"]);
  });
  it("sorts by name and by home/room (numeric)", () => {
    expect(ids(sortRosterRows(rows, { key: "resident", dir: "asc" }))).toEqual(["2", "1", "3"]);
    expect(ids(sortRosterRows(rows, { key: "facility", dir: "asc" }))).toEqual(["2", "3", "1"]);
  });
  it("filters by inclusive date range and drops rows with no date", () => {
    const f = filterRosterRows(rows, { dateField: "since", from: "2026-01-15", to: "2026-02-01" });
    expect(ids(f)).toEqual(["2"]);
    expect(ids(filterRosterRows(rows, { dateField: "move_in", from: "2024-01-01" }))).toEqual(["1", "3"]);
  });
  it("filters by home and name", () => {
    expect(ids(filterRosterRows(rows, { facilityId: "H1" }))).toEqual(["2", "3"]);
    expect(ids(filterRosterRows(rows, { search: "bak" }))).toEqual(["1"]);
  });
  it("formats a stored date without a timezone shift", () => {
    expect(formatRosterDate("2026-01-05")).toBe("Jan 5, 2026");
    expect(formatRosterDate(null)).toBe("—");
  });
});
