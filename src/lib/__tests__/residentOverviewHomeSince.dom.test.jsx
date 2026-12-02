// @vitest-environment jsdom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { format, parseISO } from "date-fns";
import { describe, it, expect, vi, afterEach } from "vitest";

// The REAL ResidentOverviewCard and the REAL homeSince helper. Mocked: the entity layer and the four child sections that fetch their
// own data (they render nothing here). What this proves: the "At This Home Since" line prints the same text the old line printed
// (format(parseISO(activeAssignment.start_date), "MMM d, yyyy")) whenever the helper agrees with the active row's own start, and
// follows the spec's caller rules otherwise.
vi.mock("@/api/base44Client", () => ({ base44: { entities: new Proxy({}, { get: () => ({ filter: async () => [], update: async () => ({}) }) }) } }));
vi.mock("@/components/residents/HealthFlagsSection", () => ({ default: () => null }));
vi.mock("@/components/billing/BillingFlagsSection", () => ({ default: () => null }));
vi.mock("@/components/residents/MasterCareNavigatorCard", () => ({ default: () => null }));
vi.mock("@/components/residents/CaseWorkerCard", () => ({ default: () => null }));

import ResidentOverviewCard from "@/components/residents/ResidentOverviewCard";
import { resolveAssignmentHomes } from "@/lib/homeSince";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container;
let root;
afterEach(async () => {
  await act(async () => { root.unmount(); });
  container.remove();
});

const RESIDENT = { id: "res-1", first_name: "Test", last_name: "Resident", status: "active", move_in_date: "2020-01-01" };
const OLD_FORMULA = (start) => format(parseISO(start), "MMM d, yyyy");

async function render(props) {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={qc}>
        <ResidentOverviewCard resident={RESIDENT} identityEndRef={{ current: null }} {...props} />
      </QueryClientProvider>,
    );
  });
  return container;
}

// the value printed under the "At This Home Since" label, or null when the line is absent
function homeSinceText(el) {
  const label = [...el.querySelectorAll("span")].find((s) => s.textContent === "At This Home Since");
  return label ? label.nextElementSibling.textContent : null;
}

// Bed -> Room -> Facility for two homes
const bedMap = { b1: { id: "b1", room_id: "r1" }, b2: { id: "b2", room_id: "r2" }, b3: { id: "b3", room_id: "r3" } };
const roomMap = { r1: { id: "r1", facility_id: "A" }, r2: { id: "r2", facility_id: "A" }, r3: { id: "r3", facility_id: "B" } };
const asg = (id, status, start, end, bed) => ({ id, status, start_date: start, end_date: end, bed_id: bed });
const history = (rows) => resolveAssignmentHomes(rows, bedMap, roomMap);

describe("single active assignment: the new line prints exactly what the old formula printed", () => {
  // every shape of date that could trip a formatter: leap day, year ends, single digits, a day-31
  for (const start of ["2026-11-30", "2024-02-29", "2025-12-31", "2026-01-01", "2026-03-09", "2019-10-05", "2026-07-31"]) {
    it(`start ${start}`, async () => {
      const active = asg("a1", "active", start, null, "b1");
      const el = await render({ activeAssignment: active, assignmentHistory: history([active]) });
      expect(homeSinceText(el)).toBe(OLD_FORMULA(start));
    });
  }

  it("with earlier COMPLETED rows at other homes (a normal transfer) it still prints the active row's start", async () => {
    const rows = [asg("a0", "completed", "2024-01-01", "2024-06-14", "b3"), asg("a1", "active", "2024-06-15", null, "b1")];
    const el = await render({ activeAssignment: rows[1], assignmentHistory: history(rows) });
    expect(homeSinceText(el)).toBe(OLD_FORMULA("2024-06-15"));
  });

  it("the old way (no history prop) prints the same text, so a caller that does not pass the prop is unchanged", async () => {
    const active = asg("a1", "active", "2026-11-30", null, "b1");
    const withHelper = await render({ activeAssignment: active, assignmentHistory: history([active]) });
    const a = homeSinceText(withHelper);
    await act(async () => { root.unmount(); });
    container.remove();
    const legacy = await render({ activeAssignment: active });
    expect(homeSinceText(legacy)).toBe(a);
    expect(a).toBe("Nov 30, 2026");
  });
});

describe("the helper decides when the answer is different", () => {
  it("a room change inside the same home shows the date the stay at THIS home began, not the new room's start", async () => {
    const rows = [asg("a0", "completed", "2024-01-01", "2024-06-14", "b1"), asg("a1", "active", "2024-06-15", null, "b2")];
    const el = await render({ activeAssignment: rows[1], assignmentHistory: history(rows) });
    expect(homeSinceText(el)).toBe("Jan 1, 2024");
    expect(homeSinceText(el)).not.toBe(OLD_FORMULA("2024-06-15"));
  });

  it("readmission to the same home after a gap shows the readmission date", async () => {
    const rows = [asg("a0", "completed", "2024-01-01", "2024-02-10", "b1"), asg("a1", "active", "2024-03-01", null, "b1")];
    const el = await render({ activeAssignment: rows[1], assignmentHistory: history(rows) });
    expect(homeSinceText(el)).toBe("Mar 1, 2024");
  });
});

describe("the spec's caller rules", () => {
  it("active row with no home (broken Bed -> Room chain): keeps today's behavior and shows the active row's own start", async () => {
    const active = asg("a1", "active", "2025-05-05", null, "no-such-bed");
    const el = await render({ activeAssignment: active, assignmentHistory: history([active]) });
    expect(homeSinceText(el)).toBe(OLD_FORMULA("2025-05-05"));
  });

  it("no active assignment: the line is hidden (as before)", async () => {
    const done = asg("a0", "completed", "2024-01-01", "2024-06-14", "b1");
    const el = await render({ activeAssignment: undefined, assignmentHistory: history([done]) });
    expect(homeSinceText(el)).toBeNull();
  });

  it("the helper is authoritative: history with no active row hides the line even if a stale activeAssignment prop is passed", async () => {
    const done = asg("a0", "completed", "2024-01-01", "2024-06-14", "b1");
    const stale = asg("a9", "active", "2025-01-01", null, "b1");
    const el = await render({ activeAssignment: stale, assignmentHistory: history([done]) });
    expect(homeSinceText(el)).toBeNull();
  });

  it("no assignments at all: the line is hidden", async () => {
    const el = await render({ activeAssignment: undefined, assignmentHistory: [] });
    expect(homeSinceText(el)).toBeNull();
  });

  it("active row with no start date: the line is hidden (as before)", async () => {
    const active = asg("a1", "active", null, null, "b1");
    const el = await render({ activeAssignment: active, assignmentHistory: history([active]) });
    expect(homeSinceText(el)).toBeNull();
  });

  it("two active rows: shows the latest start (the helper's choice)", async () => {
    const rows = [asg("a1", "active", "2024-01-01", null, "b1"), asg("a2", "active", "2024-09-01", null, "b3")];
    const el = await render({ activeAssignment: rows[0], assignmentHistory: history(rows) });
    expect(homeSinceText(el)).toBe("Sep 1, 2024");
  });
});

describe("the card does not compute the date itself", () => {
  it("the source calls currentHomeStart and has no gap or run logic of its own", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync("src/components/residents/ResidentOverviewCard.jsx", "utf8");
    expect(src).toContain('import { currentHomeStart } from "@/lib/homeSince"');
    expect(src).not.toMatch(/maxGap|86400000|Date\.UTC|run_row_count/);
  });

  it("ResidentDetail passes the card the resolved history (Assignment -> Bed -> Room -> Facility), not a resident column", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync("src/pages/ResidentDetail.jsx", "utf8");
    expect(src).toContain("resolveAssignmentHomes(allAssignments, bedMap, roomMap)");
    expect(src).toContain("assignmentHistory={assignmentHistory}");
    expect(src).not.toMatch(/resolveAssignmentHomes\([^)]*assigned_facility_id/);
  });
});
