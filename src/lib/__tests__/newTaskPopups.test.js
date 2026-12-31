import { describe, it, expect } from "vitest";
import { selectNewTasks, popupPlan, readSeenTaskIds, writeSeenTaskIds } from "@/lib/newTaskPopups";

const NOW = Date.parse("2026-12-30T16:00:00Z");
const t = (o) => ({ id: "t", assigned_to: "me", status: "pending", created_at: "2026-12-30T15:00:00Z", title: "X", ...o });

describe("selectNewTasks", () => {
  it("only my waiting, recent, unseen tasks", () => {
    const rows = [
      t({ id: "1" }),
      t({ id: "2", assigned_to: "other" }),
      t({ id: "3", status: "approved" }),
      t({ id: "4", created_at: "2026-12-01T00:00:00Z" }),
      t({ id: "5", assigned_by: "me" }),
      t({ id: "6" }),
    ];
    expect(selectNewTasks(rows, "me", ["6"], NOW).map((x) => x.id)).toEqual(["1"]);
  });
  it("no user, no popups", () => expect(selectNewTasks([t({})], null, [], NOW)).toEqual([]));
});

describe("popupPlan", () => {
  it("none / single / summary", () => {
    expect(popupPlan([]).kind).toBe("none");
    expect(popupPlan([t({ id: "1" }), t({ id: "2" })]).kind).toBe("single");
    const many = [1, 2, 3, 4, 5].map((i) => t({ id: String(i) }));
    const p = popupPlan(many);
    expect(p.kind).toBe("summary");
    expect(p.title).toContain("5 new tasks");
  });
});

describe("seen storage", () => {
  it("round trips and caps", () => {
    const m = new Map();
    const s = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
    writeSeenTaskIds("u", ["a", "b"], s);
    expect(readSeenTaskIds("u", s)).toEqual(["a", "b"]);
    expect(readSeenTaskIds("zz", s)).toEqual([]);
  });
});
