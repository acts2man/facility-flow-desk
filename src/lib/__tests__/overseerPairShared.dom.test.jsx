// @vitest-environment jsdom
import React from "react";
import { readFileSync } from "node:fs";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { MemoryRouter } from "react-router-dom";

const rpc = vi.hoisted(() => vi.fn());
const db = vi.hoisted(() => ({ rows: [] }));
vi.mock("@/lib/supabaseClient", () => ({
  supabase: {
    rpc, auth: { getUser: async () => ({ data: { user: { id: "me" } } }) },
    from: (t) => {
      const q = { select: () => q, eq: () => q, is: () => q, lte: () => q, gte: () => Promise.resolve({ data: db.rows }),
        in: () => Promise.resolve({ data: [{ id: "other", first_name: "Pat", last_name: "Lee" }] }) };
      return t === "facility" ? { select: () => Promise.resolve({ data: [] }) } : q;
    },
  },
}));
vi.mock("@/lib/overseerLeadershipWalkthroughApi", () => ({ signedPhotoUrl: async () => ({ ok: false }) }));
import TrainingLiveSection from "@/components/overseer/TrainingLiveSection";
import { draftIsStale, lastHandoffMs, forgetLocalDraft } from "@/lib/overseerPairApi";

const FORM = { kind: "walkthrough", form_id: "w1", facility_id: "h9", home_number: "9", week_start: "2027-01-04", started_by: "Pat Lee", answered: 12 };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let root, el;
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 20)); });
const show = async (p) => { el = document.createElement("div"); document.body.append(el); root = createRoot(el); act(() => root.render(<MemoryRouter><TrainingLiveSection {...p} /></MemoryRouter>)); await settle(); };
const click = async (text) => { const b = [...el.querySelectorAll("button")].find((x) => x.textContent === text); expect(b, text).toBeTruthy(); act(() => b.click()); await settle(); };
beforeEach(() => { rpc.mockReset(); db.rows = []; });
afterEach(() => { if (root) act(() => root.unmount()); root = null; el?.remove(); });

describe("training pair that shares work", () => {
  it("covered half sees nothing unless the window shares work", async () => {
    db.rows = [{ covering_user_id: "other", covered_user_id: "me" }];
    await show();
    expect(el.textContent).toBe(""); expect(rpc).not.toHaveBeenCalled();
  });
  it("covering half of an ordinary training pair keeps the read-only view and asks for no forms", async () => {
    db.rows = [{ covering_user_id: "me", covered_user_id: "other" }];
    await show(); expect(el.textContent).toContain("Watch Pat Lee"); expect(rpc).not.toHaveBeenCalled();
  });
  it("takes a form over only after the confirm, then reloads", async () => {
    db.rows = [{ covering_user_id: "other", covered_user_id: "me", shared_work: true }];
    let forms = [FORM];
    rpc.mockImplementation(async (n) => n === "overseer_pair_forms" ? { data: { ok: true, forms } } : ((forms = []), { data: { ok: true } }));
    const onChanged = vi.fn(); await show({ onChanged });
    await click("Finish this one");
    expect(rpc).not.toHaveBeenCalledWith("overseer_form_take_over", expect.anything());
    await click("Yes, I'll finish it");
    expect(el.textContent).toContain("You now have the Home #9 walkthrough");
    expect(rpc).toHaveBeenCalledWith("overseer_form_take_over", { p_kind: "walkthrough", p_form_id: "w1" });
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(el.textContent).not.toContain("Finish this one");
  });
  it("shows the database's reason when refused", async () => {
    db.rows = [{ covering_user_id: "other", covered_user_id: "me", shared_work: true }];
    rpc.mockImplementation(async (n) => n === "overseer_pair_forms" ? { data: { ok: true, forms: [FORM] } } : { data: { ok: false, error: "This one is already finished." } });
    const onChanged = vi.fn(); await show({ onChanged });
    await click("Finish this one"); await click("Yes, I'll finish it");
    expect(el.textContent).toContain("This one is already finished."); expect(onChanged).not.toHaveBeenCalled();
  });
});

describe("old answers kept on a phone", () => {
  it("are stale only when a hand-over happened after they were saved", () => {
    expect(draftIsStale(100, null)).toBe(false);
    expect(draftIsStale(100, 200)).toBe(true);
    expect(draftIsStale(300, 200)).toBe(false);
    expect(draftIsStale(undefined, 200)).toBe(true);
  });
  it("a failed or missing answer never drops a draft", async () => {
    rpc.mockResolvedValueOnce({ error: { message: "x" } }); expect(await lastHandoffMs("w")).toBeNull();
    rpc.mockRejectedValueOnce(new Error("offline")); expect(await lastHandoffMs("w")).toBeNull();
    rpc.mockResolvedValueOnce({ data: "2027-01-04T10:00:00Z" }); expect(await lastHandoffMs("w")).toBe(Date.parse("2027-01-04T10:00:00Z"));
  });
  it("taking over clears only that home and week on this phone", () => {
    const removed = []; forgetLocalDraft({ removeItem: (k) => removed.push(k) }, "me", FORM);
    expect(removed).toHaveLength(1); expect(removed[0]).toContain("h9"); expect(removed[0]).toContain("2027-01-04");
  });
  it("both walkthrough screens and the scorecard check before sending", () => {
    for (const f of ["visit/GuidedVisit", "WalkthroughForm"]) {
      const s = readFileSync(`src/components/overseer/${f}.jsx`, "utf8");
      expect(s.indexOf("await lastHandoffMs(w.id)")).toBeGreaterThan(0);
      expect(s.indexOf("await lastHandoffMs(w.id)")).toBeLessThan(s.indexOf("if (restored?.answers) flush(w.id)"));
    }
    expect(readFileSync("src/components/overseer/scorecard/KindScorecard.jsx", "utf8")).toContain("await lastHandoffMs(st.scorecard.id)");
  });
});

describe("migration 20270105030000", () => {
  const SQL = readFileSync("supabase/migrations/20270105030000_training_pair_shared_work.sql", "utf8");
  it("limits sharing to training pairs, locks the hand-over table and the new functions", () => {
    expect(SQL).toContain("overseer_cover_shared_is_training");
    expect(SQL).toMatch(/alter table public\.overseer_form_handoff enable row level security/);
    for (const f of ["overseer_pair_forms()", "overseer_form_take_over(text, uuid)", "overseer_form_last_handoff(uuid)", "overseer_cover_set_shared(uuid, boolean, boolean)"]) {
      expect(SQL).toContain(`revoke all on function public.${f} from public, anon;`);
    }
  });
});
