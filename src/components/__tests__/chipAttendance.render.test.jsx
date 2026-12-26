// Scheduling board: the attendance control on a shift chip, and the dialog's
// Attendance box (regression). Node environment (renderToString, no jsdom), like
// the other *.render.test.jsx files, so this checks WHAT RENDERS and under which
// rule. It cannot click; the click paths are listed under "Not checked" in the PR.
import { describe, it, expect, vi } from "vitest";
import React from "react";
import { renderToString } from "react-dom/server";

vi.hoisted(() => {
  const win = { location: { href: "http://localhost/", search: "", pathname: "/" }, addEventListener() {}, removeEventListener() {} };
  win.self = win;
  win.top = win;
  globalThis.window = win;
});
vi.mock("@/api/base44Client", () => ({ base44: { entities: {}, auth: { me: async () => ({}) } } }));

vi.mock("@/lib/schedulingData", () => ({
  createAssignment: vi.fn(), reassignCellStaff: vi.fn(), setLeadNote: vi.fn(), setCellConfirmed: vi.fn(),
  setCellLocked: vi.fn(), setCellAck: vi.fn(), setCellBreaksManual: vi.fn(), clearCellBreaksManual: vi.fn(),
  setCellTrainee: vi.fn(), setTraineeForRemainingShifts: vi.fn(), plannedShiftWindow: vi.fn(),
}));
vi.mock("@/components/ui/use-toast", () => ({ useToast: () => ({ toast() {} }) }));
vi.mock("@/components/scheduling/StaffPicker", () => ({ default: () => null }));

import ScheduleGrid from "@/components/scheduling/ScheduleGrid";
import { AttendancePanel } from "@/components/scheduling/CellActionsDialog";

const home = { id: "h1", home_number: 7, name: "Test Home", llc_label: "LLC" };
const day = { iso: "2026-11-17", dow: "Tue", label: "Nov 17", weekend: false };
const staffById = { s1: { id: "s1", name: "Ana Reyes", status: "active" } };
const shift = (o = {}) => ({ id: "a1", facility_id: "h1", service_date: "2026-11-17", slot: 1, staff_id: "s1", ...o });

const grid = (rows, props = {}) =>
  renderToString(
    <ScheduleGrid
      days={[day]} homes={[home]} staffById={staffById}
      cellIndex={{ "h1|2026-11-17": rows }}
      canManage isAdmin={false}
      onChipAttendance={async () => true}
      {...props}
    />,
  );

const MENU = 'aria-label="Attendance for Ana Reyes"';

describe("chip attendance control — who sees it", () => {
  it("shows for a manager on an ordinary shift", () => {
    expect(grid([shift()])).toContain(MENU);
  });
  it("hidden without schedule-manage rights", () => {
    expect(grid([shift()], { canManage: false })).not.toContain(MENU);
  });
  it("hidden on a locked shift unless the viewer is an admin", () => {
    expect(grid([shift({ locked: true })])).not.toContain(MENU);
    expect(grid([shift({ locked: true })], { isAdmin: true })).toContain(MENU);
  });
  it("hidden on a cancelled shift, even for an admin", () => {
    expect(grid([shift({ status: "cancelled" })], { isAdmin: true })).not.toContain(MENU);
  });
  it("hidden on an unassigned slot", () => {
    expect(grid([shift({ staff_id: null, source_name: "Someone" })])).not.toContain("Attendance for");
  });
  it("hidden when the page supplies no handler", () => {
    expect(grid([shift()], { onChipAttendance: undefined })).not.toContain(MENU);
  });
  it("never on the grey unscheduled (orphan timecard) chip", () => {
    const orphan = new Map([["h1|2026-11-17", [{ id: "t1", staff_id: "s1", status: "submitted" }]]]);
    const html = grid([], { orphanIndex: orphan });
    expect(html).toContain("unscheduled");
    expect(html).not.toContain("Attendance for");
  });
});

describe("chip attendance control — behaviour hooks in the markup", () => {
  const html = grid([shift()]);
  it("is a real button that does not start a drag and is reachable without hover", () => {
    const tag = html.match(/<button[^>]*aria-label="Attendance for Ana Reyes"[^>]*>/)[0];
    expect(tag).toContain('type="button"');
    expect(tag).toContain('draggable="false"');
    expect(tag).toContain("focus:opacity-100"); // keyboard focus reveals it
    expect(tag).toContain("[@media(hover:none)]:opacity-100"); // touch: always visible
    expect(tag).toContain("group-hover/chip:opacity-100"); // mouse: on chip hover
  });
  it("the shift stays draggable and the chip keeps its remove button", () => {
    expect(html).toContain('draggable="true"');
  });
  it("keeps its remove button when the page supplies one", () => {
    expect(grid([shift()], { onChipRemove: () => {} })).toContain("Remove Ana Reyes from this shift");
  });
});

describe("chip shows the current attendance state", () => {
  it("nothing when no state is recorded", () => {
    const h = grid([shift()]);
    expect(h).not.toContain("Attendance: ");
  });
  it("Late with the expected time, Absent, NCNS", () => {
    const late = grid([shift({ ack_status: "late", expected_arrival: "07:45:00" })]);
    expect(late).toContain("Late 07:45");
    expect(late).toContain("Attendance: Late — expected 07:45");
    expect(grid([shift({ ack_status: "absent", absence_reason: "Sick" })])).toContain(">Absent<");
    expect(grid([shift({ exception_type: "no_call_no_show" })])).toContain(">NCNS<");
  });
  it("not on a cancelled shift", () => {
    // The page feeds cancelledIds from isCancelledShift(row), so mirror that here.
    const cancelledIds = new Set(["a1"]);
    expect(grid([shift({ ack_status: "late", status: "cancelled" })], { cancelledIds })).not.toContain("Attendance: ");
  });
});

describe("regression — the cell dialog's Attendance box", () => {
  const panel = (rowProps, props = {}) =>
    renderToString(<AttendancePanel row={shift(rowProps)} editable busy={false} onWrite={async () => {}} {...props} />);

  it("still offers Confirmed, Late, Absent and No-call-no-show", () => {
    const h = panel();
    for (const t of ["Confirmed", "Late", "Absent", "No-call-no-show"]) expect(h).toContain(t);
    expect(h).toContain("Attendance");
    expect(h).toContain("No response yet");
  });
  it("offers Clear only when a state is recorded", () => {
    expect(panel()).not.toContain("Clear");
    expect(panel({ ack_status: "late", expected_arrival: "07:30:00" })).toContain("Clear");
    expect(panel({ exception_type: "no_call_no_show" })).toContain("Clear");
  });
  it("shows the state badge with the same wording as before", () => {
    expect(panel({ ack_status: "late", expected_arrival: "07:30:00" })).toContain("Late — expected 07:30");
    expect(panel({ ack_status: "absent", absence_reason: "Sick" })).toContain("Absent — Sick");
    expect(panel({ exception_type: "no_call_no_show" })).toContain("No-call-no-show (office)");
  });
  it("read-only (not editable) shows the badge but no buttons", () => {
    const h = panel({ ack_status: "absent", absence_reason: "Sick" }, { editable: false });
    expect(h).toContain("Absent — Sick");
    expect(h).not.toContain("<button");
  });
});
