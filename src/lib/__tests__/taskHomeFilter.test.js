import { describe, it, expect } from "vitest";
import { filterTasksByHome, homeFilterOptions, HOME_FILTER_ALL } from "@/lib/taskHomeFilter";

const tasks = [
  { id: "1", facility_id: "a" }, { id: "2", facility_id: "b" }, { id: "3", facility_id: null }, { id: "4", facility_id: "a" },
];
const facilities = [
  { id: "b", home_number: "12", name: "#12 Beta" }, { id: "a", home_number: "4", name: "#4 Alpha" }, { id: "c", home_number: "1", name: "#1 Unused" },
];

describe("task home filter", () => {
  it("keeps everything for All homes, including tasks with no home", () => {
    expect(filterTasksByHome(tasks, HOME_FILTER_ALL)).toHaveLength(4);
    expect(filterTasksByHome(tasks, undefined)).toHaveLength(4);
  });
  it("keeps only the chosen home's tasks", () => {
    expect(filterTasksByHome(tasks, "a").map((t) => t.id)).toEqual(["1", "4"]);
  });
  it("lists only homes that appear on a task, by home number", () => {
    expect(homeFilterOptions(tasks, facilities).map((f) => f.id)).toEqual(["a", "b"]);
  });
  it("survives bad input", () => {
    expect(filterTasksByHome(null, "a")).toEqual([]);
    expect(homeFilterOptions(null, null)).toEqual([]);
  });
});
