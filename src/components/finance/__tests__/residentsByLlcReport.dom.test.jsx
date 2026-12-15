// @vitest-environment jsdom
// Residents by LLC — the rendered report. The rules live in @/lib/residentsByLlc
// and are tested there; this file checks what the table actually PAINTS: an LLC
// heading with its own count, the resident rows under it, the grand total, and
// that an LLC is never headed by a bare code. Room numbers come from an
// in-memory Room fake, so the component's own fetch is exercised.
import { describe, it, expect, vi, beforeEach } from "vitest";
import React from "react";
import { createRoot } from "react-dom/client";
import { act } from "react-dom/test-utils";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
globalThis.React = React;

const store = vi.hoisted(() => ({ rooms: [] }));
vi.mock("@/api/base44Client", () => ({
  base44: { entities: { Room: { list: async () => store.rooms.map(r => ({ ...r })) } } },
}));

import ResidentsByLlcReport from "@/components/finance/ResidentsByLlcReport.jsx";

const LLCS = [
  { id: "u1", llc_id: "LLC-0002", name: "1 North American Investment Company LLC", dba_name: "Abundant Peace" },
  { id: "u2", llc_id: "LLC-0013", name: "Sacramento Senior Care LLC", dba_name: null },
];
const FACILITIES = [
  { id: "f1", name: "#7 Abundant Peace I", display_name: "Abundant Peace I", llc_id: "LLC-0002", status: "active" },
  { id: "f2", name: "#23 Sac Senior Care II", display_name: "", llc_id: "LLC-0013", status: "active" },
];
const RESIDENTS = [
  { id: "p1", first_name: "Jane", last_name: "Doe",    status: "active",     llc_id: "LLC-0002", assigned_facility_id: "f1", assigned_room_id: "r1", move_in_date: "2026-03-04", placement_type: "in_house" },
  { id: "p2", first_name: "Alan", last_name: "Adams",  status: "active",     llc_id: "LLC-0002", assigned_facility_id: "f1", assigned_room_id: null,  move_in_date: null,         placement_type: null },
  { id: "p3", first_name: "Carl", last_name: "Carter", status: "active",     llc_id: "LLC-0013", assigned_facility_id: "f2", assigned_room_id: "r2", move_in_date: "2025-11-20", placement_type: "bed_lease" },
  { id: "p4", first_name: "Dina", last_name: "Dunn",   status: "discharged", llc_id: "LLC-0013", assigned_facility_id: "f2", assigned_room_id: "r2", move_in_date: "2024-01-02", placement_type: "in_house" },
];

async function mount(props = {}) {
  store.rooms = [
    { id: "r1", facility_id: "f1", room_number: "101" },
    { id: "r2", facility_id: "f2", room_number: "2B" },
  ];
  const host = document.createElement("div");
  document.body.appendChild(host);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    createRoot(host).render(
      <QueryClientProvider client={qc}>
        <ResidentsByLlcReport
          residents={RESIDENTS}
          facilities={FACILITIES}
          allLLCs={LLCS}
          scopeLLCIds={[]}
          asOf="2026-12-09"
          search=""
          facilityId={null}
          residentId={null}
          {...props}
        />
      </QueryClientProvider>,
    );
  });
  // The component's own Room fetch settles some ticks later; wait until the
  // query client is idle (and has rendered) so room numbers are on screen
  // before anything is asserted. One microtask was not always enough.
  for (let i = 0; i < 50; i += 1) {
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
    if (qc.isFetching() === 0) break;
  }
  return host;
}

beforeEach(() => { document.body.innerHTML = ""; });

describe("Residents by LLC — rendered", () => {
  it("heads each LLC by name with its own count, and totals at the bottom", async () => {
    const host = await mount();
    const text = host.textContent;
    expect(text).toContain("Abundant Peace · 2 residents");
    expect(text).toContain("Sacramento Senior Care LLC · 1 resident");
    expect(text).toContain("Grand Total — 3 residents across 2 LLCs");
  });

  it("never heads a group with a bare LLC code", async () => {
    const host = await mount();
    expect(host.textContent).not.toMatch(/LLC-\d{4}/);
  });

  it("lists each resident 'Last, First' with home, room, move-in and placement", async () => {
    const host = await mount();
    const text = host.textContent;
    expect(text).toContain("Doe, Jane");
    expect(text).toContain("Adams, Alan");
    expect(text).toContain("Abundant Peace I");      // display_name
    expect(text).toContain("Sac Senior Care II");    // name, "#23 " stripped
    expect(text).toContain("101");
    expect(text).toContain("2B");
    expect(text).toContain("Mar 4, 2026");
    expect(text).toContain("In house");
    expect(text).toContain("Bed lease");
    expect(text).toContain("Not set");               // placement_type is null
  });

  it("links each resident to their record", async () => {
    const host = await mount();
    const hrefs = [...host.querySelectorAll("a")].map(a => a.getAttribute("href"));
    expect(hrefs).toContain("/residents/p1");
    expect(hrefs).toContain("/residents/p3");
  });

  it("shows Active only by default — the discharged resident is not listed", async () => {
    const host = await mount();
    expect(host.textContent).not.toContain("Dunn, Dina");
    expect(host.textContent).toContain("Active");    // the caption says which status
  });

  it("narrows to one resident when the page passes a resident id", async () => {
    const host = await mount({ residentId: "p3" });
    expect(host.textContent).toContain("Grand Total — 1 resident across 1 LLC");
    expect(host.textContent).not.toContain("Doe, Jane");
  });

  it("narrows by the page's typed search text", async () => {
    const host = await mount({ search: "carter" });
    expect(host.textContent).toContain("Carter, Carl");
    expect(host.textContent).not.toContain("Doe, Jane");
    expect(host.textContent).toContain("Grand Total — 1 resident");
  });

  it("says so plainly when nothing matches", async () => {
    const host = await mount({ search: "nobody here" });
    expect(host.textContent).toContain("No residents found for the selected filters.");
  });
});
