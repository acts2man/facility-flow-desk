import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// ============================================================================
// THE BOARD DOES NOT WRITE TO timesheet_link. THE TRIGGER DOES.
//
// The whole design of this guardrail work rests on one division of labour:
//
//   the popups capture INTENT — "this is a split, and Golden Residence pays it";
//                               "yes, cancel their Activity Log for this day";
//                               "swap Deaja onto this shift"
//   the database ACTS on it   — trg_timesheet_link_on_schedule_change revokes a
//                               link that no longer names the person on the
//                               board and queues a replacement through
//                               timesheet_link_dispatch; check_missing_timesheet_links
//                               sweeps nightly for whatever slipped past.
//
// A client that also revokes would be a second, racing authority over the same
// rows, and it would get the one case that matters WRONG: a 'used' link must
// never be retired, because it is the only record of who actually filed the
// hours. The trigger refuses to touch one and raises a critical alert instead.
//
// So this is a structural assertion, not a behavioural one: it reads the
// scheduling board's own source and fails if any of it ever learns to write to
// timesheet_link. A unit test cannot catch a write that a future edit adds to a
// path the test does not exercise; a source scan can.
//
// SCOPE, and why it is not the whole tree. src/lib/timesheetLinkResend.js DOES
// write to timesheet_link — deliberately, with its own guarded status check —
// and it is the office's Resend action on the Timesheets screen, not the board.
// That module is out of scope here and is excluded by name rather than by
// weakening the rule. If the board ever needs to retire a link, it should call
// that module, not learn to do it itself.
// ============================================================================

const ROOT = path.resolve(process.cwd(), "src");

// Everything the scheduling board is built from.
const SCHEDULING_SOURCES = [
  "pages/Scheduling.jsx",
  "components/scheduling",
  "lib/schedulingData.js",
  "lib/scheduleIntent.js",
  "lib/schedulingIssues.js",
  "lib/schedulingValidation.js",
  "lib/doubleBooking.js",
  "lib/timesheetLinkSend.js",
];

// A PostgREST write against the table, in any of the shapes this codebase uses.
// `from('timesheet_link')` followed anywhere in the same statement by insert /
// update / upsert / delete.
const WRITE_PATTERNS = [
  /from\(\s*['"`]timesheet_link['"`]\s*\)[\s\S]{0,400}?\.(insert|update|upsert|delete)\s*\(/,
  /entities\.TimesheetLink\s*\.\s*(create|update|delete|bulkCreate)\s*\(/,
];

function collectFiles(rel) {
  const abs = path.join(ROOT, rel);
  if (!fs.existsSync(abs)) return [];
  if (fs.statSync(abs).isFile()) return [abs];
  return fs.readdirSync(abs)
    .filter((f) => /\.(js|jsx)$/.test(f))
    .map((f) => path.join(abs, f));
}

// Comments talk about timesheet_link constantly — that is the point of them.
// Strip them so prose can never fail (or pass) this test.
function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .split("\n")
    .filter((l) => !/^\s*\/\//.test(l))
    .map((l) => l.replace(/\s\/\/.*$/, ""))
    .join("\n");
}

describe("no scheduling-board client path writes to timesheet_link", () => {
  const files = SCHEDULING_SOURCES.flatMap(collectFiles);

  it("finds the board's source to scan (a silent zero-file scan proves nothing)", () => {
    expect(files.length).toBeGreaterThan(10);
    expect(files.some((f) => f.endsWith("Scheduling.jsx"))).toBe(true);
    expect(files.some((f) => f.endsWith("schedulingData.js"))).toBe(true);
    expect(files.some((f) => f.endsWith("scheduleIntent.js"))).toBe(true);
  });

  it.each([
    ["MoveOrSplitDialog.jsx"],
    ["SwapCaregiverDialog.jsx"],
    ["RemoveShiftConfirmDialog.jsx"],
    ["CellActionsDialog.jsx"],
  ])("the guardrail dialog %s is present in the scan", (name) => {
    expect(files.some((f) => f.endsWith(name))).toBe(true);
  });

  it("writes nowhere in it", () => {
    const offenders = [];
    for (const file of files) {
      const src = stripComments(fs.readFileSync(file, "utf8"));
      for (const re of WRITE_PATTERNS) {
        if (re.test(src)) offenders.push(path.relative(ROOT, file));
      }
    }
    expect(offenders).toEqual([]);
  });

  it("reads it — the guardrails still have to know who submitted", () => {
    const src = fs.readFileSync(path.join(ROOT, "lib/schedulingData.js"), "utf8");
    expect(src).toMatch(/from\('timesheet_link'\)[\s\S]{0,200}\.select\(/);
  });
});
