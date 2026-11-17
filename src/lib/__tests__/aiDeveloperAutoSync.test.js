import { describe, it, expect, vi } from "vitest";
import { threadsToSync, syncOnce, SYNC_MAX_THREADS } from "../aiDeveloperAutoSync.js";

const row = (id, status, issue = 1) => ({ id, link: status ? { status, issue_number: issue } : null });

describe("auto-sync picks only threads where GitHub may still have news", () => {
  it("includes running and finished-but-checking assignments, never waiting-on-the-administrator ones", () => {
    const rows = [row("a", "sent"), row("b", "investigating"), row("c", "in_progress"), row("d", "pr_ready"), row("e", "needs_info"), row("f", "plan_proposed"), row("g", "closed"), row("h", "superseded"), row("i", null), row("j", "accepted", null)];
    expect(threadsToSync(rows)).toEqual(["a", "b", "c", "d"]);
  });
  it("is capped so a long queue cannot flood GitHub, and tolerates bad input", () => {
    expect(threadsToSync(Array.from({ length: 20 }, (_, i) => row("t" + i, "sent")))).toHaveLength(SYNC_MAX_THREADS);
    expect(threadsToSync(undefined)).toEqual([]); expect(threadsToSync([null, {}])).toEqual([]);
  });
});

describe("syncOnce", () => {
  it("refreshes threads one after another, survives a failure, and does nothing in a hidden tab", async () => {
    const order = []; const f = vi.fn(async (id) => { order.push(id); if (id === "b") throw new Error("boom"); });
    const r = await syncOnce([row("a", "sent"), row("b", "sent"), row("c", "sent")], f);
    expect(order).toEqual(["a", "b", "c"]); expect(r).toEqual({ attempted: 3, failed: 1 });
    const g = vi.fn(); expect(await syncOnce([row("a", "sent")], g, { visible: () => false })).toEqual({ attempted: 0, failed: 0 }); expect(g).not.toHaveBeenCalled();
  });
});
