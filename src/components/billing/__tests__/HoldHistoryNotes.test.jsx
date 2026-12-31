// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { buildHoldNotesEdit, isHoldNotesEdit } from "@/lib/holdNotesEdit";

const store = { event: null, updates: [] };
vi.mock("@/api/base44Client", () => ({
  base44: { entities: { ResidentHoldEvent: {
    filter: vi.fn(async (q) => (q.id ? [store.event] : [store.event])),
    update: vi.fn(async (id, patch) => { store.updates.push(patch); store.event = { ...store.event, ...patch }; }),
    delete: vi.fn(),
  }, ResidentAlert: { filter: vi.fn(async () => []), update: vi.fn() } } },
}));
vi.mock("@/lib/AuthContext", () => ({ useAuth: () => ({ user: { email: "a@b.test" }, functionalRole: "x" }) }));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));
vi.mock("@/lib/supabaseStorageClient", () => ({ uploadFileToSupabase: vi.fn() }));
vi.mock("@/components/ui/StorageLink", () => ({ default: () => null }));
vi.mock("../HoldEventDialog.jsx", () => ({ default: () => null }));

import HoldHistory from "../HoldHistory.jsx";

const base = { id: "h1", resident_id: "r1", hold_reason: "hospital", status: "returned", hold_start: "2026-12-01T10:00:00Z",
  hold_end: "2026-12-03T10:00:00Z", notes: "old", billing_paused: true,
  hold_reason_history: [{ reason: "er", notes: null, changed_at: "2026-12-01T10:00:00Z" }] };
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let host, root;
const tick = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });
async function wrap(ro) {
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  await act(async () => { root.render(<QueryClientProvider client={new QueryClient()}><HoldHistory residentId="r1" resident={{ id: "r1" }} readOnly={ro} /></QueryClientProvider>); });
  await tick();
}
const btn = (t) => [...host.querySelectorAll("button")].find((b) => b.textContent.trim() === t);
async function type(el, v) {
  const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value").set;
  await act(async () => { set.call(el, v); el.dispatchEvent(new Event("input", { bubbles: true })); });
}

describe("buildHoldNotesEdit", () => {
  it("appends one entry and changes only notes + history", () => {
    const p = buildHoldNotesEdit({ event: base, newNotes: "new", changedBy: "a@b.test", now: new Date("2026-12-17T00:00:00Z") });
    expect(Object.keys(p).sort()).toEqual(["hold_reason_history", "notes"]);
    expect(p.notes).toBe("new");
    expect(p.hold_reason_history).toHaveLength(2);
    expect(p.hold_reason_history[0]).toEqual(base.hold_reason_history[0]);
    expect(p.hold_reason_history[1]).toMatchObject({ type: "notes_edited", old_notes: "old", new_notes: "new", changed_by: "a@b.test", changed_at: "2026-12-17T00:00:00.000Z" });
    expect(isHoldNotesEdit(p.hold_reason_history[1])).toBe(true);
    expect(isHoldNotesEdit(base.hold_reason_history[0])).toBe(false);
  });
  it("returns null when unchanged", () => {
    expect(buildHoldNotesEdit({ event: base, newNotes: " old " })).toBeNull();
  });
});

describe("HoldHistory notes edit", () => {
  beforeEach(() => { store.event = { ...base }; store.updates = []; });
  afterEach(() => { act(() => root.unmount()); host.remove(); });
  it("edits notes on a returned hold without touching other fields", async () => {
    await wrap(false);
    await act(async () => { btn("Add/Edit Notes").click(); });
    await type(host.querySelector("textarea"), "fixed");
    await act(async () => { btn("Save Notes").click(); });
    await tick();
    expect(store.updates).toHaveLength(1);
    expect(Object.keys(store.updates[0]).sort()).toEqual(["hold_reason_history", "notes"]);
    expect(store.event).toMatchObject({ notes: "fixed", hold_start: base.hold_start, hold_end: base.hold_end, status: "returned", hold_reason: "hospital", billing_paused: true });
  });
  it("works on an active hold", async () => {
    store.event = { ...base, status: "active", hold_end: null };
    await wrap(false);
    expect(btn("Add/Edit Notes")).toBeTruthy();
  });
  it("shows a Notes edited row", async () => {
    store.event = { ...base, hold_reason_history: [...base.hold_reason_history, { type: "notes_edited", old_notes: "a", new_notes: "b", changed_by: "x@y.test", changed_at: "2026-12-17T00:00:00Z" }] };
    await wrap(false);
    expect(host.textContent).toContain("Notes edited");
    expect(host.textContent).toContain("x@y.test");
  });
  it("offers no edit control when readOnly", async () => {
    await wrap(true);
    expect(host.textContent).toContain("Notes:");
    expect(btn("Add/Edit Notes")).toBeUndefined();
  });
});
