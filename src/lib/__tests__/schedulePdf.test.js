import { describe, it, expect, vi, beforeEach } from "vitest";
import { exportSchedulePdf } from "@/lib/schedulePdf";

// jsPDF#save reaches for the browser to hand the file over, and it is an OWN
// property of each document (not the prototype), so there is nothing to spy on.
// The real document is still built — only the handover is intercepted, which is
// what lets the assertions below inspect the finished doc.
const saveCalls = vi.hoisted(() => []);
vi.mock("jspdf", async (importOriginal) => {
  const actual = await importOriginal();
  function jsPDFStub(...args) {
    const doc = new actual.jsPDF(...args);
    doc.save = (filename) => {
      saveCalls.push({ filename, doc });
      return doc;
    };
    return doc;
  }
  return { ...actual, jsPDF: jsPDFStub, default: jsPDFStub };
});

// Smoke coverage for the schedule PDF renderer. The point is not to assert on
// pixels — it is that the document actually BUILDS for every view the board can
// be in, paginates 7 days to a page, and never throws on the shapes the grid
// really hands it (an empty home-day, a cancelled row, an unlinked spreadsheet
// name with no staff record, a trainee).

const HOMES = [
  { id: "f1", home_number: "23", name: "Rose Manor", llc_id: "LLC-0002", llc_label: "Beta Care LLC" },
  { id: "f2", home_number: "7", name: "Oak House", llc_id: "LLC-0001", llc_label: "Alpha Homes LLC" },
  { id: "f3", home_number: "11", name: "Elm Court", llc_id: "LLC-0001", llc_label: "Alpha Homes LLC" },
];

const STAFF_BY_ID = {
  s1: { id: "s1", first: "Carla", last: "Hudson", name: "Carla Hudson" },
  s2: { id: "s2", first: "Dee", last: "Ngo", name: "Dee Ngo" },
};

function buildDays(startISO, count) {
  const [Y, M, D] = startISO.split("-").map(Number);
  return Array.from({ length: count }, (_, i) => {
    const d = new Date(Date.UTC(Y, M - 1, D + i));
    const iso = `${d.getUTCFullYear()}-${`${d.getUTCMonth() + 1}`.padStart(2, "0")}-${`${d.getUTCDate()}`.padStart(2, "0")}`;
    const dow = d.getUTCDay();
    return { iso, weekend: dow === 0 || dow === 6 };
  });
}

// One covered home-day, one cancelled-only home-day, one home-day left open.
function buildCellIndex(days) {
  const idx = {};
  days.forEach((d, i) => {
    idx[`f1|${d.iso}`] = [
      { id: `a-${i}-1`, facility_id: "f1", service_date: d.iso, slot: 1, staff_id: "s1" },
      { id: `a-${i}-2`, facility_id: "f1", service_date: d.iso, slot: 2, staff_id: "s2", is_trainee: true },
    ];
    idx[`f2|${d.iso}`] = [
      // Cancelled, and unlinked (source_name only) — both odd shapes at once.
      { id: `c-${i}`, facility_id: "f2", service_date: d.iso, slot: 1, source_name: "Marcus Webb", status: "cancelled" },
    ];
    // f3 is deliberately absent from the index → an Open home-day.
  });
  return idx;
}

const PERIOD = { period_start: "2026-08-22", period_end: "2026-09-04" };

beforeEach(() => {
  saveCalls.length = 0;
});

function run(overrides = {}) {
  const days = overrides.days || buildDays("2026-08-24", 7);
  const cellIndex = overrides.cellIndex || buildCellIndex(days);
  const cancelledIds = new Set(
    Object.values(cellIndex).flat().filter((r) => r.status === "cancelled").map((r) => r.id),
  );
  return exportSchedulePdf({
    viewMode: "week",
    rangeStart: days[0]?.iso || "",
    rangeEnd: days[days.length - 1]?.iso || "",
    days,
    homes: HOMES,
    cellIndex,
    staffById: STAFF_BY_ID,
    cellIssues: new Map(),
    cancelledIds,
    timecardKeys: new Set(),
    period: PERIOD,
    generatedBy: "troy@example.com",
    filterLabel: "",
    ...overrides,
  });
}

describe("exportSchedulePdf", () => {
  it("renders a week and names the file after the visible range", () => {
    run();
    expect(saveCalls).toHaveLength(1);
    expect(saveCalls[0].filename).toBe("schedule_2026-08-24_to_2026-08-30.pdf");
  });

  it("puts 7 days on a page — a 14-day pay period is two pages", () => {
    const days = buildDays("2026-08-22", 14);
    run({ viewMode: "period", days, cellIndex: buildCellIndex(days) });
    expect(saveCalls[0].filename).toBe("schedule_2026-08-22_to_2026-09-04.pdf");
    expect(saveCalls[0].doc.getNumberOfPages()).toBe(2);
  });

  it("carries a short final block — a 31-day month is five pages", () => {
    const days = buildDays("2026-08-01", 31);
    run({ viewMode: "month", days, cellIndex: buildCellIndex(days) });
    expect(saveCalls[0].doc.getNumberOfPages()).toBe(5);
  });

  it("renders the day view as a single-page roster", () => {
    const days = buildDays("2026-08-24", 1);
    run({ viewMode: "day", days, cellIndex: buildCellIndex(days) });
    expect(saveCalls[0].filename).toBe("schedule_2026-08-24_to_2026-08-24.pdf");
    expect(saveCalls[0].doc.getNumberOfPages()).toBe(1);
  });

  it("still renders when the board is filtered down to nothing but open days", () => {
    const days = buildDays("2026-08-24", 7);
    run({ days, cellIndex: {}, homes: HOMES });
    expect(saveCalls).toHaveLength(1);
  });

  it("names the active filters on the document without throwing", () => {
    run({ filterLabel: 'Alpha Homes LLC · Oak House · "hud" · issue filter active' });
    expect(saveCalls).toHaveLength(1);
  });

  it("renders with no pay period (day/week/month views can have none)", () => {
    run({ period: null, generatedBy: "" });
    expect(saveCalls).toHaveLength(1);
  });

  it("refuses an empty range rather than producing a blank document", () => {
    expect(() => run({ days: [], rangeStart: "", rangeEnd: "" })).toThrow(/no visible days/i);
    expect(saveCalls).toHaveLength(0);
  });
});

// Owner rule 2026-12-30: a printed page never names Sacramento Senior Care. The header names the homes' own LLC
// when every home on the PDF shares one, and nothing when they do not.
describe("company line", () => {
  const pdfText = (doc) => doc.output();
  it("homes from two LLCs: no company line, and never the head company name", () => {
    run();
    const t = pdfText(saveCalls[0].doc);
    expect(t).not.toMatch(/Sacramento Senior/i);
  });
  it("homes from one LLC: that LLC's name", () => {
    run({ homes: HOMES.filter((h) => h.llc_id === "LLC-0001") });
    const t = pdfText(saveCalls[0].doc);
    expect(t).toContain("Alpha Homes LLC");
    expect(t).not.toMatch(/Sacramento Senior/i);
  });
});
