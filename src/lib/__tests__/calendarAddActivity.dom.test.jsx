// @vitest-environment jsdom
// Overseer calendar Add activity (owner 2026-12-22): Leadership's "For" list has Select all, and a time someone is already
// booked for shows a double-booking pop-up that warns but never blocks.
import { describe, it, expect, vi, afterEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const rpc = vi.hoisted(() => ({ saves: [], reads: [], items: [], readFails: false }));
vi.mock("@/lib/calendarApi", () => ({
  calendarHomeResidents: async () => ({ residents: [] }),
  calendarRead: async (from, to, ids) => { rpc.reads.push([from, to, ids]); if (rpc.readFails) throw new Error("x"); return { items: rpc.items }; },
  calendarEntrySave: async (args) => { rpc.saves.push(args); return { ok: true, id: "new" }; },
}));
import AddActivityDialog from "@/components/calendar/AddActivityDialog";
import { pacificInstant } from "@/lib/overseerCalendar";

const people = [
  { user_id: "lead", role: "executive_director", name: "Leader", homes: [] },
  { user_id: "k", role: "home_overseer", name: "Kristine Griffis", homes: [] },
  { user_id: "d", role: "home_overseer", name: "Diana Garcia Lara", homes: [] },
];
const initial = { kind: "meeting", title: "Meeting", facilityId: "", residentId: "", date: "2026-12-28", start: "09:00", end: "10:00", notes: "" };

let root; let host;
afterEach(() => { act(() => root?.unmount()); host?.remove(); rpc.saves = []; rpc.reads = []; rpc.items = []; rpc.readFails = false; });
const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
function mount(props) {
  host = document.createElement("div"); document.body.appendChild(host); root = createRoot(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  act(() => root.render(<QueryClientProvider client={qc}><AddActivityDialog open onOpenChange={() => {}} initial={initial} people={people} me="lead" isLeadership {...props} /></QueryClientProvider>));
}
const byText = (t) => [...document.querySelectorAll("button, label")].find((el) => el.textContent.trim() === t);
const checkbox = (label) => byText(label).querySelector("button[role=checkbox]");

describe("Add activity", () => {
  it("Select all ticks every overseer, and unticks them", async () => {
    mount({ defaultPeople: [] });
    await act(async () => checkbox("Select all").click());
    expect(checkbox("Kristine Griffis").getAttribute("data-state")).toBe("checked");
    expect(checkbox("Diana Garcia Lara").getAttribute("data-state")).toBe("checked");
    await act(async () => checkbox("Select all").click());
    expect(checkbox("Kristine Griffis").getAttribute("data-state")).toBe("unchecked");
  });

  it("warns when someone is already booked, saves only after Book it anyway", async () => {
    rpc.items = [{ id: "x", entry_id: "other", user_id: "k", source: "entry", kind: "meeting", title: "Training at Home #16",
      date: "2026-12-28", starts_at: pacificInstant("2026-12-28", "09:30"), ends_at: pacificInstant("2026-12-28", "10:30") }];
    mount({ defaultPeople: ["k", "d"] });
    await act(async () => byText("Add to calendar").click()); await flush();
    expect(rpc.reads[0]).toEqual(["2026-12-28", "2026-12-28", ["k", "d"]]);
    expect(rpc.saves.length).toBe(0);
    expect(document.body.textContent).toContain("Kristine Griffis is already scheduled at this time");
    expect(document.body.textContent).toContain("Training at Home #16");
    await act(async () => byText("Book it anyway").click()); await flush();
    expect(rpc.saves.length).toBe(1);
  });

  it("saves straight away when nobody is booked, or when the check cannot be read", async () => {
    mount({ defaultPeople: ["k"] });
    await act(async () => byText("Add to calendar").click()); await flush();
    expect(rpc.saves.length).toBe(1);
    act(() => root.unmount()); host.remove();
    rpc.readFails = true;
    mount({ defaultPeople: ["k"] });
    await act(async () => byText("Add to calendar").click()); await flush();
    expect(rpc.saves.length).toBe(2);
  });
});
